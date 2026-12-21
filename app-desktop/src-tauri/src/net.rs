// Kết nối bạn bè (WebSocket tới relay). Thiết kế cho RAM thấp:
//  - một luồng chặn (blocking) duy nhất, không có runtime async, không có WebView nào chạy nền;
//  - TLS dùng chính thư viện của hệ điều hành (native-tls), không đóng gói thêm thư viện mã hóa;
//  - luồng ngủ trong lúc chờ dữ liệu (đọc có timeout ngắn), không tốn CPU khi rảnh.
use super::*;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::time::{Instant, SystemTime};
use tungstenite::{client::IntoClientRequest, http::HeaderValue, stream::MaybeTlsStream, Error as WsErr, Message};

pub const DEFAULT_SERVER: &str = "https://bubu-relay.love-bubu.workers.dev";
const POLL: Duration = Duration::from_millis(300); // chu kỳ kiểm tra tin cần gửi / dừng luồng
const PING_EVERY: Duration = Duration::from_secs(20);
const DEAD_AFTER: Duration = Duration::from_secs(45); // quá lâu không nhận được gì (kể cả pong) -> coi là chết, nối lại
const WAKE_GAP: Duration = Duration::from_secs(10); // đồng hồ nhảy quá mức này giữa hai vòng lặp -> máy vừa thức dậy
const MAX_CHAT: usize = 30;
const MAX_REMINDERS: usize = 50;
const DAY_MS: i64 = 24 * 3600 * 1000;
const MAX_AHEAD: i64 = 8 * DAY_MS; // chỉ hẹn trước tối đa 8 ngày

#[derive(Default)]
pub struct NetState {
    tx: Mutex<Option<Sender<String>>>,
    gen: AtomicU64, // tăng mỗi lần kết nối lại: luồng cũ thấy số khác thì tự thoát
    up: AtomicBool,
}

fn valid_id(s: &str, min: usize, max: usize, extra: &[char]) -> bool {
    (min..=max).contains(&s.len()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || extra.contains(&c))
}

fn net_set(app: &AppHandle, status: &str, online: Option<u64>) {
    let _g = lk(&RMW);
    let mut n = get(app, "net").filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
    n["status"] = json!(status);
    if let Some(o) = online {
        n["online"] = json!(o);
    }
    set_one(app, "net", n);
}

// mã định danh máy (ngẫu nhiên, tạo một lần) để máy chủ biết tin nào máy này đã nhận
fn client_id(app: &AppHandle) -> String {
    if let Some(Value::String(c)) = get(app, "cid") {
        if valid_id(&c, 8, 32, &[]) {
            return c;
        }
    }
    const ABC: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let id: String = (0..20).map(|_| ABC[rnd(app, ABC.len())] as char).collect();
    set_one(app, "cid", json!(id));
    id
}

fn build_url(server: &str, room: &str, cid: &str) -> Option<String> {
    let s = server.trim().trim_end_matches('/');
    let (scheme, rest) = s.split_once("://")?;
    let ws = match scheme {
        "https" | "wss" => "wss",
        "http" | "ws" => "ws",
        _ => return None,
    };
    let host = rest.split('/').next().filter(|h| !h.is_empty())?;
    if !valid_id(room, 8, 48, &['-']) {
        return None;
    }
    Some(format!("{ws}://{host}/ws?room={room}&cid={cid}"))
}

pub fn connect(app: &AppHandle) {
    let core = app.state::<Core>();
    let gen = core.net.gen.fetch_add(1, Ordering::SeqCst) + 1;
    core.net.up.store(false, Ordering::SeqCst);
    *lk(&core.net.tx) = None;

    let c = cfg(app);
    let server = c["server"].as_str().unwrap_or("").to_string();
    let room = c["room"].as_str().unwrap_or("").trim().to_lowercase();
    let url = if server.is_empty() || room.is_empty() { None } else { build_url(&server, &room, &client_id(app)) };
    let Some(url) = url else {
        net_set(app, "off", Some(0));
        return;
    };
    let (tx, rx) = channel::<String>();
    *lk(&core.net.tx) = Some(tx);
    let app2 = app.clone();
    let _ = std::thread::Builder::new()
        .name("bubu-net".into())
        .stack_size(512 * 1024)
        .spawn(move || run(app2, url, rx, gen));
}

// dừng hẳn kết nối (trước khi cài bản cập nhật): luồng mạng thấy gen đổi sẽ tự đóng socket và thoát
pub fn shutdown(app: &AppHandle) {
    let core = app.state::<Core>();
    core.net.gen.fetch_add(1, Ordering::SeqCst);
    core.net.up.store(false, Ordering::SeqCst);
    *lk(&core.net.tx) = None;
}

fn open(url: &str) -> Result<tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>, String> {
    let mut req = url.into_client_request().map_err(|e| e.to_string())?;
    // máy chủ nhận diện app desktop qua Origin này (xem relay-server/worker.js)
    req.headers_mut().insert("Origin", HeaderValue::from_static("tauri://localhost"));
    // có giới hạn thời gian cho cả bước nối TCP lẫn bắt tay TLS: sau khi máy thức dậy mạng có thể chưa sẵn sàng,
    // không được để luồng kẹt vô hạn ở đây
    let uri = req.uri().clone();
    let host = uri.host().ok_or("thiếu host")?.to_string();
    let port = uri.port_u16().unwrap_or(if uri.scheme_str() == Some("wss") { 443 } else { 80 });
    // getaddrinfo không có timeout (sau khi máy thức dậy có thể kẹt rất lâu): phân giải ở luồng phụ, chờ tối đa 8 giây
    let (dtx, drx) = channel::<Result<Vec<std::net::SocketAddr>, String>>();
    let h2 = host.clone();
    let _ = std::thread::Builder::new().name("bubu-dns".into()).stack_size(256 * 1024).spawn(move || {
        let r = std::net::ToSocketAddrs::to_socket_addrs(&(h2.as_str(), port)).map(|i| i.collect()).map_err(|e| e.to_string());
        let _ = dtx.send(r);
    });
    let addrs = drx.recv_timeout(Duration::from_secs(8)).map_err(|_| "phân giải tên miền quá thời gian".to_string())??;
    let mut last_err = String::from("không phân giải được địa chỉ");
    let mut conn = None;
    for addr in addrs {
        match std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(10)) {
            Ok(s) => {
                conn = Some(s);
                break;
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    let stream = conn.ok_or(last_err)?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_nodelay(true);
    let (ws, _) = tungstenite::client_tls(req, stream).map_err(|e| e.to_string())?;
    Ok(ws)
}

fn set_timeout(ws: &mut tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>) {
    let _ = match ws.get_mut() {
        MaybeTlsStream::Plain(s) => s.set_read_timeout(Some(POLL)),
        MaybeTlsStream::NativeTls(s) => s.get_ref().set_read_timeout(Some(POLL)),
        _ => Ok(()),
    };
}

fn run(app: AppHandle, url: String, rx: Receiver<String>, gen: u64) {
    let alive = |a: &AppHandle| a.state::<Core>().net.gen.load(Ordering::SeqCst) == gen;
    let mut retry = 0u32;
    while alive(&app) {
        net_set(&app, "connecting", None);
        match open(&url) {
            Ok(mut ws) => {
                if !alive(&app) {
                    let _ = ws.close(None); // đã có luồng mới thay thế: không được ghi đè trạng thái của nó
                    return;
                }
                set_timeout(&mut ws);
                retry = 0;
                app.state::<Core>().net.up.store(true, Ordering::SeqCst);
                net_set(&app, "on", None);
                dbg(&app, "net: connected");
                pump(&app, &mut ws, &rx, gen);
            }
            Err(e) => dbg(&app, &format!("net: connect error: {e}")),
        }
        if !alive(&app) {
            return;
        }
        app.state::<Core>().net.up.store(false, Ordering::SeqCst);
        net_set(&app, "off", Some(0));
        retry += 1;
        let wait = 30.min(1u64 << retry.min(5)); // 2,4,8,16,30,30… giây
        for _ in 0..wait * 2 {
            if !alive(&app) {
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
}

fn pump(app: &AppHandle, ws: &mut tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>, rx: &Receiver<String>, gen: u64) {
    let mut last_ping = Instant::now();
    let mut last_rx = Instant::now();
    let mut last_wall = SystemTime::now(); // đồng hồ treo tường vẫn chạy khi máy ngủ (Instant thì không)
    loop {
        let wall = SystemTime::now();
        if wall.duration_since(last_wall).map(|d| d > WAKE_GAP).unwrap_or(true) {
            dbg(app, "net: máy vừa thức dậy, nối lại");
            wake(app); // đánh thức bộ lập lịch để kiểm tra mốc nhắc ngay, không chờ hết phút
            return;
        }
        last_wall = wall;
        if last_rx.elapsed() > DEAD_AFTER {
            dbg(app, "net: không thấy phản hồi, nối lại");
            return;
        }
        if app.state::<Core>().net.gen.load(Ordering::SeqCst) != gen {
            let _ = ws.close(None);
            return;
        }
        loop {
            match rx.try_recv() {
                Ok(m) => {
                    if ws.send(Message::Text(m)).is_err() {
                        return;
                    }
                }
                Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => break,
            }
        }
        if last_ping.elapsed() >= PING_EVERY {
            if ws.send(Message::Text("ping".into())).is_err() {
                return;
            }
            last_ping = Instant::now();
        }
        match ws.read() {
            Ok(Message::Text(t)) => {
                last_rx = Instant::now();
                on_message(app, &t)
            }
            Ok(Message::Close(_)) => return,
            Ok(_) => last_rx = Instant::now(),
            Err(WsErr::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => return,
        }
    }
}

// ---------- tin nhận ----------
struct Msg {
    scene: String,
    text: String,
    from: String,
    fx: String,
    pos: String,
    sz: String,
    snd: String,
    ts: i64,
    at: i64, // giờ hẹn (ms), 0 = tin thường
    rid: String,
}

fn pick<'a>(v: &'a Value, allowed: &[&str]) -> String {
    v.as_str().filter(|s| allowed.contains(s)).unwrap_or("").to_string()
}

// tên file âm thanh người gửi chọn (nằm trong thư mục audio/): chỉ nhận tên thuần, đuôi wav/mp3/ogg
fn snd_name(v: &Value) -> String {
    let s = v.as_str().unwrap_or("");
    let l = s.to_lowercase();
    let ok = !s.is_empty() && s.chars().count() <= 80 && !s.contains(['/', '\\']) && !s.chars().any(|c| c.is_control())
        && (l.ends_with(".wav") || l.ends_with(".mp3") || l.ends_with(".ogg"));
    if ok { s.to_string() } else { String::new() }
}

fn clean(d: &Value) -> Option<Msg> {
    if !d.is_object() {
        return None;
    }
    let scene = d["scene"].as_str().filter(|s| valid_id(&s.to_lowercase(), 1, 32, &['_', '-'])).unwrap_or("").to_string();
    let text: String = d["text"].as_str().unwrap_or("").chars().take(140).collect();
    if scene.is_empty() && text.is_empty() {
        return None;
    }
    let rid = d["rid"].as_str().filter(|r| valid_id(r, 8, 24, &[])).unwrap_or("").to_string();
    let at = d["at"].as_i64().filter(|a| !rid.is_empty() && *a > 0 && *a < now_ms() + MAX_AHEAD).unwrap_or(0);
    Some(Msg {
        at,
        rid,
        scene,
        text,
        from: d["from"].as_str().unwrap_or("").chars().take(20).collect(),
        fx: pick(&d["fx"], &["up", "run", "bounce", "wiggle", "random"]),
        pos: pick(&d["pos"], &["br", "bl", "tr", "tl", "c"]),
        sz: pick(&d["sz"], &["s", "m", "l", "xl"]),
        snd: snd_name(&d["snd"]),
        ts: d["ts"].as_i64().unwrap_or_else(now_ms),
    })
}

fn add_chat(app: &AppHandle, me: bool, m: &Msg) {
    let _g = lk(&RMW);
    let mut chat = get(app, "chat").and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let mut entry = json!({ "me": me, "from": m.from, "text": m.text, "scene": m.scene, "ts": m.ts });
    if m.at > 0 {
        chat.retain(|c| c["rid"].as_str() != Some(m.rid.as_str())); // lời nhắc hẹn giờ chỉ có một dòng
        entry["at"] = json!(m.at);
        entry["rid"] = json!(m.rid);
    }
    chat.push(entry);
    chat.sort_by_key(|c| c["ts"].as_i64().unwrap_or(0));
    let skip = chat.len().saturating_sub(MAX_CHAT);
    set_one(app, "chat", Value::Array(chat.into_iter().skip(skip).collect()));
}

fn bump_unread(app: &AppHandle, k: i64) {
    let _g = lk(&RMW);
    let n = get(app, "unread").and_then(|v| v.as_i64()).unwrap_or(0) + k;
    set_one(app, "unread", json!(n));
}

fn show_friend(app: &AppHandle, m: &Msg) {
    if cfg(app)["dnd"].as_bool().unwrap_or(false) {
        return; // vẫn lưu tin, chỉ không hiện lên màn hình
    }
    show(app, json!({ "scene": m.scene, "text": m.text, "from": m.from, "fx": m.fx, "pos": m.pos, "sz": m.sz, "snd": m.snd, "friend": true }));
}

// ---------- lời nhắc bạn bè hẹn giờ ----------
// Máy này giữ lời nhắc trong store "freminds" và tự hiện đúng giờ, không cần người gửi còn online.
fn reminders(app: &AppHandle) -> Vec<Value> {
    get(app, "freminds").and_then(|v| v.as_array().cloned()).unwrap_or_default()
}

fn keep_reminder(app: &AppHandle, m: &Msg) {
    let _g = lk(&RMW);
    let mut list = reminders(app);
    if list.iter().any(|x| x["rid"].as_str() == Some(m.rid.as_str())) {
        return;
    }
    list.push(json!({ "rid": m.rid, "at": m.at, "scene": m.scene, "text": m.text, "from": m.from, "fx": m.fx, "pos": m.pos, "sz": m.sz, "snd": m.snd }));
    list.sort_by_key(|x| x["at"].as_i64().unwrap_or(0));
    list.truncate(MAX_REMINDERS);
    set_one(app, "freminds", Value::Array(list));
}

// gọi mỗi phút: hiện lời nhắc đến giờ (nhiều lời nhắc cùng giờ thì mỗi phút một cái)
pub fn run_reminders(app: &AppHandle) {
    let due = {
        let _g = lk(&RMW);
        let mut list = reminders(app);
        if !list.first().map(|x| x["at"].as_i64().unwrap_or(0) <= now_ms()).unwrap_or(false) {
            return;
        }
        let first = list.remove(0);
        set_one(app, "freminds", Value::Array(list)); // bỏ ra trước để không nhắc trùng
        first
    };
    let at = due["at"].as_i64().unwrap_or(0);
    // đến giờ tin mới xuất hiện trong khung chat của người nhận ("due" không có "ts" nên lấy giờ hiện tại)
    if let Some(m) = clean(&due) {
        add_chat(app, false, &m);
    }
    bump_unread(app, 1);
    // không làm phiền, hoặc mở máy trễ quá 24 giờ: chỉ báo ở mục Nhắn tin
    if cfg(app)["dnd"].as_bool().unwrap_or(false) || now_ms() - at > DAY_MS {
        return;
    }
    let from = due["from"].as_str().filter(|f| !f.is_empty()).unwrap_or("Bạn bè");
    let hm = chrono::DateTime::from_timestamp_millis(at).map(|t| t.with_timezone(&Local).format("%H:%M").to_string()).unwrap_or_default();
    let mut o = due.clone();
    o["from"] = json!(format!("{from} · hẹn {hm}"));
    o["friend"] = json!(true);
    o["remind"] = json!(true);
    show(app, o);
}

fn mark_cancelled(app: &AppHandle, rid: &str) {
    let _g = lk(&RMW);
    let list: Vec<Value> = reminders(app).into_iter().filter(|x| x["rid"].as_str() != Some(rid)).collect();
    set_one(app, "freminds", Value::Array(list));
    let mut chat = get(app, "chat").and_then(|v| v.as_array().cloned()).unwrap_or_default();
    for c in chat.iter_mut().filter(|c| c["rid"].as_str() == Some(rid)) {
        c["cancelled"] = json!(true);
    }
    set_one(app, "chat", Value::Array(chat));
}

pub fn cancel_reminder(app: &AppHandle, rid: &str) -> Value {
    if !valid_id(rid, 8, 24, &[]) {
        return json!({ "ok": false });
    }
    let core = app.state::<Core>();
    // lời nhắc đang giữ ở máy này thì gỡ được cả khi offline
    let mine = reminders(app).iter().any(|x| x["rid"].as_str() == Some(rid));
    let sent = core.net.up.load(Ordering::SeqCst)
        && lk(&core.net.tx).as_ref().map(|t| t.send(json!({ "t": "cancel", "rid": rid }).to_string()).is_ok()).unwrap_or(false);
    if !sent && !mine {
        return json!({ "ok": false });
    }
    mark_cancelled(app, rid);
    json!({ "ok": true })
}

fn on_cancel(app: &AppHandle, d: &Value) {
    if let Some(rid) = d["rid"].as_str().filter(|r| valid_id(r, 8, 24, &[])) {
        mark_cancelled(app, rid);
    }
}

pub fn on_message(app: &AppHandle, data: &str) {
    let Ok(d) = serde_json::from_str::<Value>(data) else { return }; // "pong"…
    match d["t"].as_str().unwrap_or("") {
        "presence" => {
            net_set(app, "on", Some(d["n"].as_u64().unwrap_or(0)));
            // phiên bản máy chủ: từ 2 trở lên mới có lời nhắc hẹn giờ
            let _g = lk(&RMW);
            if let Some(mut n) = get(app, "net").filter(|v| v.is_object()) {
                n["v"] = json!(d["v"].as_u64().unwrap_or(1));
                set_one(app, "net", n);
            }
        }
        "cancel" => on_cancel(app, &d),
        "history" => {
            // tin nhận lúc offline: đưa hết vào chat, chỉ hiện nhân vật cho tin mới nhất
            let all: Vec<Msg> = d["msgs"].as_array().map(|a| a.iter().filter_map(clean).collect()).unwrap_or_default();
            let skip = all.len().saturating_sub(20);
            let list: Vec<&Msg> = all.iter().skip(skip).collect();
            for m in &list {
                if m.at > 0 {
                    keep_reminder(app, m); // giữ ẩn; bộ lập lịch sẽ hiện trong vòng một phút nếu đã đến giờ
                } else {
                    add_chat(app, false, m);
                }
            }
            for c in d["msgs"].as_array().into_iter().flatten().filter(|c| c["t"] == "cancel") {
                on_cancel(app, c);
            }
            let plain = list.iter().filter(|m| m.at == 0).count();
            if plain > 0 {
                bump_unread(app, plain as i64);
            }
            if let Some(last) = list.iter().rev().find(|m| m.at == 0) {
                show_friend(app, last);
            }
        }
        "signal" => {
            let Some(m) = clean(&d) else { return };
            if m.at > 0 {
                keep_reminder(app, &m); // hẹn giờ: giữ ẩn, đến giờ mới hiện (cả trong chat)
            } else {
                add_chat(app, false, &m);
                bump_unread(app, 1);
                show_friend(app, &m);
            }
        }
        _ => {}
    }
}

// ---------- tin gửi đi (gọi từ giao diện) ----------
pub fn send(app: &AppHandle, msg: &Value) -> Value {
    let core = app.state::<Core>();
    let c = cfg(app);
    let scene = msg["scene"].as_str().unwrap_or("").to_string();
    let scene_ok = scene.is_empty() || valid_id(&scene.to_lowercase(), 1, 32, &['_', '-']);
    let mut text: String = msg["text"].as_str().unwrap_or("").trim().chars().take(140).collect();
    if text.is_empty() && !scene.is_empty() && scene_ok {
        text = default_text(app, &scene).chars().take(140).collect(); // ảnh không kèm chữ: dùng lời nhắn có sẵn của ảnh
    }
    if !scene_ok || (scene.is_empty() && text.is_empty()) || !core.net.up.load(Ordering::SeqCst) {
        return json!({ "ok": false });
    }
    let nick = c["nick"].as_str().unwrap_or("");
    let (mut at, mut rid) = (0i64, String::new());
    if !msg["at"].is_null() {
        at = msg["at"].as_i64().unwrap_or(0);
        if at <= now_ms() || at >= now_ms() + MAX_AHEAD {
            return json!({ "ok": false, "err": "time" });
        }
        if get(app, "net").and_then(|n| n["v"].as_u64()).unwrap_or(1) < 2 {
            return json!({ "ok": false, "err": "server" });
        }
        const ABC: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
        rid = (0..20).map(|_| ABC[rnd(app, ABC.len())] as char).collect();
    }
    let mut payload = json!({
        "t": "signal", "scene": scene, "text": text, "from": nick,
        "fx": pick(&msg["fx"], &["up", "run", "bounce", "wiggle", "random"]),
        "pos": pick(&msg["pos"], &["br", "bl", "tr", "tl", "c"]),
        "sz": pick(&msg["sz"], &["s", "m", "l", "xl"]),
        "snd": snd_name(&msg["snd"]),
    });
    if at > 0 {
        payload["at"] = json!(at);
        payload["rid"] = json!(rid);
    }
    let sent = lk(&core.net.tx).as_ref().map(|t| t.send(payload.to_string()).is_ok()).unwrap_or(false);
    if !sent {
        return json!({ "ok": false });
    }
    add_chat(app, true, &Msg { scene, text, from: nick.chars().take(20).collect(), fx: String::new(), pos: String::new(), sz: String::new(), snd: String::new(), ts: now_ms(), at, rid });
    json!({ "ok": true })
}
