#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Bubu desktop: lõi nhẹ bằng Rust. Không có WebView nào chạy nền:
// dữ liệu, hẹn giờ, lịch nhắc, tray đều ở đây; cửa sổ cài đặt và overlay chỉ tạo khi cần rồi hủy.

use chrono::{Datelike, Local, Timelike};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{Condvar, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};

mod net;

const CHARACTERS: &str = include_str!("../../../shared-ui/characters.json");
const GRACE_MIN: i64 = 20; // trễ quá số phút này thì bỏ qua mốc lịch
const FX: [&str; 4] = ["up", "run", "bounce", "wiggle"];

fn lk<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct TrayItems {
    auto: CheckMenuItem<tauri::Wry>,
    sched: CheckMenuItem<tauri::Wry>,
    random: CheckMenuItem<tauri::Wry>,
    sound: CheckMenuItem<tauri::Wry>,
}

struct Core {
    store: Mutex<Map<String, Value>>,
    path: PathBuf,
    wake: (Mutex<()>, Condvar),
    tray: Mutex<Option<TrayItems>>,
    seed: Mutex<u64>,
    overlay_n: Mutex<u32>,
    net: net::NetState,
}

// ---------- tiện ích ----------
fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn rnd(app: &AppHandle, n: usize) -> usize {
    if n == 0 {
        return 0;
    }
    let core = app.state::<Core>();
    let mut s = lk(&core.seed);
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    (*s % n as u64) as usize
}
fn num(v: &Value, default: f64) -> f64 {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())).unwrap_or(default)
}
fn wake(app: &AppHandle) {
    app.state::<Core>().wake.1.notify_all();
}

// ---------- log chẩn đoán (bubu.log trong thư mục dữ liệu app) ----------
fn dbg(app: &AppHandle, msg: &str) {
    use std::io::Write;
    let core = app.state::<Core>();
    if let Some(dir) = core.path.parent() {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("bubu.log")) {
            let _ = writeln!(f, "{} {}", Local::now().format("%H:%M:%S"), msg);
        }
    }
}

// ---------- dữ liệu (lưu file JSON trong thư mục dữ liệu app) ----------
fn get(app: &AppHandle, k: &str) -> Option<Value> {
    lk(&app.state::<Core>().store).get(k).cloned()
}
fn set(app: &AppHandle, items: Map<String, Value>) {
    let core = app.state::<Core>();
    let mut ch = Map::new();
    {
        let mut s = lk(&core.store);
        for (k, v) in items {
            if s.get(&k) == Some(&v) {
                continue; // không đổi: khỏi ghi đĩa, khỏi phát sự kiện
            }
            let old = s.insert(k.clone(), v.clone());
            ch.insert(k, json!({ "oldValue": old, "newValue": v }));
        }
        if ch.is_empty() {
            return;
        }
        let _ = fs::write(&core.path, serde_json::to_vec(&*s).unwrap_or_default());
    }
    let _ = app.emit("store-changed", Value::Object(ch));
    refresh_tray(app);
}
fn set_one(app: &AppHandle, k: &str, v: Value) {
    let mut m = Map::new();
    m.insert(k.into(), v);
    set(app, m);
}

fn cfg(app: &AppHandle) -> Value {
    let mut c = json!({ "interval": 60, "show_secs": 5, "sound": true, "random": false,
        "interval_max": 120, "sched_on": true, "dnd": false, "server": net::DEFAULT_SERVER, "room": "", "nick": "", "pos": "br", "size": "m" });
    if let Some(Value::Object(u)) = get(app, "config") {
        for (k, v) in u {
            c[k.as_str()] = v;
        }
    }
    c
}
fn state(app: &AppHandle) -> Value {
    let mut s = json!({ "running": false, "nextTime": null, "lastScene": null });
    if let Some(Value::Object(u)) = get(app, "state") {
        for (k, v) in u {
            s[k.as_str()] = v;
        }
    }
    s
}
fn set_state(app: &AppHandle, patch: Value) {
    let mut s = state(app);
    if let Value::Object(p) = patch {
        for (k, v) in p {
            s[k.as_str()] = v;
        }
    }
    set_one(app, "state", s);
}
fn running(app: &AppHandle) -> bool {
    state(app)["running"].as_bool().unwrap_or(false)
}

// ---------- danh mục GIF + lời nhắn + lịch (đọc characters.json và chỉnh sửa của người dùng) ----------
struct Scene {
    id: String,
    texts: Vec<String>,
    hidden: bool,
    sound: Option<String>,
    image: String,
}
struct Catalog {
    name: String,
    scenes: Vec<Scene>,
    messages: Vec<String>,
    default_sound: Option<String>,
    schedule: Value,
}

fn default_schedule() -> Value {
    json!({ "days": [1, 2, 3, 4, 5], "slots": [
        { "id": "morning", "on": true, "at": "10:00", "scene": "happy", "text": "Chào buổi sáng nè bé iu ☀️ Hôm nay mình cùng cố gắng nha!" },
        { "id": "lunch", "on": true, "at": "11:50", "scene": "eat", "text": "Sắp đến giờ ăn trưa rồi nè 🍚 Bé lưu việc đang làm lại, chuẩn bị đi ăn thôi!" },
        { "id": "noon", "on": true, "at": "13:30", "scene": "duck", "text": "Chào buổi chiều nè 🌤️ Bé ăn no rồi thì mình làm việc tiếp thôi, cố lên nha!" },
        { "id": "leave", "on": true, "at": "17:50", "scene": "hug", "text": "Sắp tan làm rồi nè ⏰ Bé nhớ chấm công trước khi về nha! Đi đường cẩn thận, về đến nhà bình an nhé 🏠💖" },
    ]})
}
fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_default()
}

// xưng hô: lời nhắn mặc định viết với {xưng}/{gọi} (và {Xưng}/{Gọi} đầu câu)
fn pron(app: &AppHandle, t: &str) -> String {
    if !t.contains('{') {
        return t.to_string();
    }
    let c = cfg(app);
    let pick = |k: &str, ok: &[&str], d: &str| c[k].as_str().filter(|s| ok.contains(s)).unwrap_or(d).to_string();
    let me = pick("self", &["anh", "em", "bé"], "anh");
    let you = pick("call", &["anh", "em", "bé"], "bé");
    let cap = |s: &str| {
        let mut ch = s.chars();
        ch.next().map(|f| f.to_uppercase().collect::<String>() + ch.as_str()).unwrap_or_default()
    };
    t.replace("{xưng}", &me).replace("{Xưng}", &cap(&me)).replace("{gọi}", &you).replace("{Gọi}", &cap(&you))
}

fn catalog(app: &AppHandle) -> Catalog {
    let chars: Value = serde_json::from_str(CHARACTERS).unwrap_or(Value::Null);
    let name = chars.as_object().and_then(|o| o.keys().next().cloned()).unwrap_or_else(|| "Bubu".into());
    let ch = &chars[name.as_str()];
    let lib = get(app, "library").unwrap_or(Value::Null);
    let mut scenes = vec![];
    for sc in ch["scenes"].as_array().cloned().unwrap_or_default() {
        let image = sc["image"].as_str().unwrap_or("").to_string();
        let id = image.rsplit_once('.').map(|x| x.0).unwrap_or(&image).to_lowercase();
        let ov = &lib["scenes"][id.as_str()];
        let def = sc["texts"]["vi"].as_str().or_else(|| sc["texts"][""].as_str()).map(|s| vec![pron(app, s)]).unwrap_or_default();
        let texts = if ov["texts"].is_array() { strings(&ov["texts"]) } else { def };
        scenes.push(Scene {
            id,
            texts,
            hidden: ov["hidden"].as_bool().unwrap_or(false),
            sound: sc["sound"].as_str().map(String::from),
            image,
        });
    }
    let mut messages: Vec<String> = strings(&ch["messages"]["vi"]).iter().map(|s| pron(app, s)).collect();
    if messages.is_empty() {
        messages = strings(&ch["messages"][""]).iter().map(|s| pron(app, s)).collect();
    }
    if messages.is_empty() {
        messages = vec![pron(app, "Uống miếng nước đi nè {gọi} ơi 💧"), pron(app, "Nghỉ xíu thôi nha, mắt {gọi} mỏi rồi đó 👀")];
    }
    let schedule = if lib["schedule"].is_object() { lib["schedule"].clone() } else { default_schedule() };
    Catalog {
        scenes,
        messages,
        default_sound: ch["defaultSound"].as_str().map(String::from),
        schedule,
        name,
    }
}

// lời nhắn có sẵn của một ảnh (dùng khi gửi ảnh mà không gõ chữ)
fn default_text(app: &AppHandle, scene: &str) -> String {
    let cat = catalog(app);
    let id = scene.to_lowercase();
    let pool = match cat.scenes.iter().find(|s| s.id == id) {
        Some(s) if !s.texts.is_empty() => &s.texts,
        _ => &cat.messages,
    };
    pool[rnd(app, pool.len())].clone()
}

// ---------- hiện nhân vật (cửa sổ overlay tạo khi cần, hủy sau vài giây) ----------
fn show(app: &AppHandle, o: Value) {
    let c = cfg(app);
    let st = state(app);
    let cat = catalog(app);
    let want = o["scene"].as_str().map(|s| s.to_lowercase());
    let mut idx = want.and_then(|w| cat.scenes.iter().position(|s| s.id == w));
    if idx.is_none() {
        let last = st["lastScene"].as_str().unwrap_or("").to_string();
        let usable: Vec<usize> = (0..cat.scenes.len()).filter(|&i| !cat.scenes[i].hidden).collect();
        let choices: Vec<usize> = usable.iter().copied().filter(|&i| cat.scenes[i].id != last).collect();
        let pool = if choices.is_empty() { usable } else { choices };
        if !pool.is_empty() {
            let i = pool[rnd(app, pool.len())];
            idx = Some(i);
            set_state(app, json!({ "lastScene": cat.scenes[i].id }));
        }
    }
    let scene = idx.map(|i| &cat.scenes[i]);
    let text = o["text"].as_str().unwrap_or("").trim().to_string();
    let message = if !text.is_empty() {
        text.clone()
    } else {
        let pool = match scene {
            Some(s) if !s.texts.is_empty() => &s.texts,
            _ => &cat.messages,
        };
        pool[rnd(app, pool.len())].clone()
    };
    let friend = o["friend"].as_bool().unwrap_or(false);
    // tin bạn bè không chỉ định kiểu -> "up"; nhắc tự động hoặc "random" -> ngẫu nhiên
    let fx = match o["fx"].as_str() {
        Some(f) if FX.contains(&f) => f.to_string(),
        Some("random") => FX[rnd(app, FX.len())].to_string(),
        _ if friend => "up".to_string(),
        _ => FX[rnd(app, FX.len())].to_string(),
    };
    // ưu tiên lựa chọn của người gửi, nếu không thì dùng cài đặt của máy này
    let pos = o["pos"].as_str().filter(|p| ["br", "bl", "tr", "tl", "c"].contains(p)).map(|p| json!(p)).unwrap_or_else(|| c["pos"].clone());
    let sz = o["sz"].as_str().filter(|p| ["s", "m", "l"].contains(p)).map(|p| json!(p)).unwrap_or_else(|| c["size"].clone());
    let tl = text.chars().count() as f64;
    let mut seconds = num(&c["show_secs"], 5.0).max(3.0);
    if friend {
        seconds = seconds.max(8.0);
    }
    if !text.is_empty() {
        seconds = seconds.max((4.0 + (tl / 12.0).ceil()).min(20.0));
    }
    let sound = if c["sound"].as_bool().unwrap_or(true) {
        scene.and_then(|s| s.sound.clone()).or(cat.default_sound.clone()).map(|f| format!("characters/{}/{}", cat.name, f))
    } else {
        None
    };
    dbg(app, &format!("show scene={:?} fx={} seconds={}", scene.map(|s| s.id.clone()), fx, seconds));
    let payload = json!({
        "type": "kublach-show", "character": cat.name, "message": message,
        "image": scene.map(|s| format!("characters/{}/{}", cat.name, s.image)),
        "from": o["from"].as_str().unwrap_or(""), "fx": fx, "pos": pos, "sz": sz, "reply": friend,
        "seconds": seconds, "sound": sound,
    });
    open_overlay(app, payload, seconds);
}

fn open_overlay(app: &AppHandle, payload: Value, seconds: f64) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        for (label, w) in app2.webview_windows() {
            if label.starts_with("overlay") {
                let _ = w.destroy();
            }
        }
        let n = {
            let core = app2.state::<Core>();
            let mut g = lk(&core.overlay_n);
            *g += 1;
            *g
        };
        let (mx, my, mw, mh) = match app2.primary_monitor().ok().flatten() {
            Some(m) => {
                let k = m.scale_factor();
                (m.position().x as f64 / k, m.position().y as f64 / k, m.size().width as f64 / k, m.size().height as f64 / k)
            }
            None => (0.0, 0.0, 1280.0, 800.0),
        };
        // tin bạn bè có ô trả lời: cửa sổ nhỏ ở đúng góc (không chặn chuột cả màn hình); tin thường: phủ màn hình, chuột đi xuyên qua
        let interactive = payload["reply"].as_bool().unwrap_or(false);
        let (x, y, w, h) = if interactive {
            let (bw, bh) = (480.0_f64.min(mw), 680.0_f64.min(mh));
            let (px, py) = match payload["pos"].as_str().unwrap_or("br") {
                "bl" => (mx, my + mh - bh),
                "tr" => (mx + mw - bw, my),
                "tl" => (mx, my),
                "c" => (mx + (mw - bw) / 2.0, my + (mh - bh) / 2.0),
                _ => (mx + mw - bw, my + mh - bh),
            };
            (px, py, bw, bh)
        } else {
            (mx, my, mw, mh)
        };
        let init = format!("window.__BUBU_PAYLOAD__={};", payload);
        dbg(&app2, &format!("overlay build n={n} at ({x},{y}) size {w}x{h}"));
        let win = WebviewWindowBuilder::new(&app2, format!("overlay-{n}"), WebviewUrl::App("overlay.html".into()))
            .initialization_script(&init)
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .shadow(false)
            .visible_on_all_workspaces(true)
            .position(x, y)
            .inner_size(w, h)
            .build();
        if let Err(e) = &win {
            dbg(&app2, &format!("overlay build ERROR: {e}"));
        }
        if let Ok(win) = win {
            dbg(&app2, "overlay built ok");
            if !interactive {
                let _ = win.set_ignore_cursor_events(true); // chuột đi xuyên qua, không cản thao tác
            }
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs_f64(seconds + if interactive { 120.0 } else { 4.0 })); // cửa sổ tương tác tự đóng khi nhân vật rời đi; đây chỉ là chốt an toàn
                let _ = win.destroy();
            });
        }
    });
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let app2 = app.clone();
    std::thread::spawn(move || {
        if app2.get_webview_window("main").is_some() {
            return;
        }
        if let Err(e) = WebviewWindowBuilder::new(&app2, "main", WebviewUrl::App("popup.html".into()))
            .title("Bubu")
            .inner_size(960.0, 680.0)
            .min_inner_size(560.0, 420.0)
            .build()
        {
            dbg(&app2, &format!("settings build ERROR: {e}"));
        }
    });
}

// ---------- hẹn giờ ----------
fn start(app: &AppHandle) {
    let c = cfg(app);
    let a = num(&c["interval"], 60.0).max(1.0) as usize;
    let secs = if c["random"].as_bool().unwrap_or(false) {
        let b = num(&c["interval_max"], 120.0).max(1.0) as usize;
        let (lo, hi) = (a.min(b), a.max(b));
        lo * 60 + rnd(app, hi * 60 - lo * 60 + 1)
    } else {
        a * 60
    };
    set_state(app, json!({ "running": true, "nextTime": now_ms() + secs as i64 * 1000, "total": secs as i64 * 1000 }));
    wake(app);
}
fn stop(app: &AppHandle) {
    set_state(app, json!({ "running": false, "nextTime": null }));
    wake(app);
}

fn run_schedule(app: &AppHandle) {
    if !cfg(app)["sched_on"].as_bool().unwrap_or(true) {
        return; // công tắc "Nhắc theo lịch" tắt thì các mốc giờ cố định im
    }
    let sched = catalog(app).schedule;
    let now = Local::now();
    let dow = now.weekday().num_days_from_sunday() as i64;
    if !sched["days"].as_array().map(|d| d.iter().any(|x| x.as_i64() == Some(dow))).unwrap_or(false) {
        return;
    }
    let today = now.format("%Y-%m-%d").to_string();
    let now_min = (now.hour() * 60 + now.minute()) as i64;
    let mut done = get(app, "sched").filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
    for slot in sched["slots"].as_array().cloned().unwrap_or_default() {
        if !slot["on"].as_bool().unwrap_or(true) {
            continue;
        }
        let id = slot["id"].as_str().unwrap_or("").to_string();
        let at = slot["at"].as_str().unwrap_or("");
        let (h, m) = match at.split_once(':') {
            Some((h, m)) => (h.parse::<i64>().unwrap_or(0), m.parse::<i64>().unwrap_or(0)),
            None => continue,
        };
        let late = now_min - (h * 60 + m);
        // dấu "đã nhắc" gắn với cả ngày lẫn giờ của mốc: đổi giờ mốc thì tính là mốc mới
        let mark = format!("{today} {at}");
        if late < 0 || late > GRACE_MIN || done[id.as_str()].as_str() == Some(mark.as_str()) {
            continue;
        }
        done[id.as_str()] = json!(mark); // đánh dấu trước để không nhắc trùng
        set_one(app, "sched", done.clone());
        show(app, json!({ "scene": slot["scene"], "text": slot["text"], "fx": "bounce" }));
    }
}

fn spawn_scheduler(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_min = -1i64;
        loop {
            let st = state(&app);
            let now = now_ms();
            let mut deadline = (now / 60000 + 1) * 60000; // đầu phút tới
            if st["running"].as_bool().unwrap_or(false) {
                if let Some(t) = st["nextTime"].as_i64() {
                    deadline = deadline.min(t);
                }
            }
            {
                let core = app.state::<Core>();
                let g = lk(&core.wake.0);
                let _ = core.wake.1.wait_timeout(g, Duration::from_millis((deadline - now).max(200) as u64));
            }
            let now = now_ms();
            let st = state(&app);
            if st["running"].as_bool().unwrap_or(false) && st["nextTime"].as_i64().map(|t| t <= now).unwrap_or(false) {
                show(&app, json!({}));
                start(&app);
            }
            if now / 60000 != last_min {
                last_min = now / 60000;
                run_schedule(&app);
            }
        }
    });
}

// ---------- tray ----------
fn refresh_tray(app: &AppHandle) {
    // set_checked chờ luồng chính trả lời: tuyệt đối không giữ khoá tray ở luồng khác khi gọi (sẽ deadlock với luồng chính).
    // Chuyển cả việc khóa + cập nhật sang luồng chính, không chờ.
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let c = cfg(&app2);
        let (r, sc, rd, sd) = (
            running(&app2),
            c["sched_on"].as_bool().unwrap_or(true),
            c["random"].as_bool().unwrap_or(false),
            c["sound"].as_bool().unwrap_or(true),
        );
        let core = app2.state::<Core>();
        let guard = lk(&core.tray);
        if let Some(t) = guard.as_ref() {
            let _ = t.auto.set_checked(r);
            let _ = t.sched.set_checked(sc);
            let _ = t.random.set_checked(rd);
            let _ = t.sound.set_checked(sd);
        }
    });
}

fn toggle_cfg(app: &AppHandle, key: &str) {
    let c = cfg(app);
    let mut m = match get(app, "config") {
        Some(Value::Object(o)) => o,
        _ => Map::new(),
    };
    m.insert(key.into(), json!(!c[key].as_bool().unwrap_or(false)));
    set_one(app, "config", Value::Object(m));
    if key == "random" && running(app) {
        start(app);
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let c = cfg(app);
    let show_now = MenuItem::with_id(app, "show", "Hiện ngay", true, None::<&str>)?;
    let auto = CheckMenuItem::with_id(app, "toggle", "Nhắc định kỳ", true, running(app), None::<&str>)?;
    let sched = CheckMenuItem::with_id(app, "sched", "Nhắc theo lịch", true, c["sched_on"].as_bool().unwrap_or(true), None::<&str>)?;
    let random = CheckMenuItem::with_id(app, "random", "Ngẫu nhiên", true, c["random"].as_bool().unwrap_or(false), None::<&str>)?;
    let sound = CheckMenuItem::with_id(app, "sound", "Âm thanh", true, c["sound"].as_bool().unwrap_or(true), None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Mở Bubu…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Thoát", true, None::<&str>)?;
    let (s1, s2) = (PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?);
    let menu = Menu::with_items(app, &[&show_now, &s1, &sched, &auto, &random, &sound, &s2, &settings, &quit])?;
    *lk(&app.state::<Core>().tray) = Some(TrayItems { auto, sched, random, sound });

    let mut b = TrayIconBuilder::with_id("tray").menu(&menu).show_menu_on_left_click(false).tooltip("Bubu");
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.on_menu_event(|app, ev| match ev.id().as_ref() {
        "show" => show(app, json!({})),
        "toggle" => {
            if running(app) {
                stop(app)
            } else {
                start(app)
            }
        }
        "sched" => toggle_cfg(app, "sched_on"),
        "random" => toggle_cfg(app, "random"),
        "sound" => toggle_cfg(app, "sound"),
        "settings" => open_settings(app),
        "quit" => app.exit(0),
        _ => {}
    })
    .on_tray_icon_event(|tray, ev| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
            open_settings(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

// ---------- lệnh cho giao diện ----------
#[tauri::command]
async fn store_get(app: AppHandle, keys: Option<Vec<String>>) -> Value {
    let core = app.state::<Core>();
    let s = lk(&core.store);
    match keys {
        None => Value::Object(s.clone()),
        Some(ks) => Value::Object(ks.into_iter().filter_map(|k| s.get(&k).map(|v| (k, v.clone()))).collect()),
    }
}
#[tauri::command]
async fn store_set(app: AppHandle, items: Map<String, Value>) {
    set(&app, items);
}
#[tauri::command]
async fn bg_message(app: AppHandle, msg: Value) -> Value {
    match msg["cmd"].as_str().unwrap_or("") {
        "start" => {
            if let Value::Object(c) = &msg["config"] {
                let mut m = match get(&app, "config") {
                    Some(Value::Object(o)) => o,
                    _ => Map::new(),
                };
                m.extend(c.clone());
                set_one(&app, "config", Value::Object(m));
            }
            start(&app);
        }
        "stop" => stop(&app),
        "show" => show(&app, json!({})),
        "preview" => show(&app, json!({ "scene": msg["scene"], "fx": "up" })),
        "restart-if-running" => {
            if running(&app) {
                start(&app)
            }
        }
        "overlay-close" => {
            // lệnh này chạy trên luồng chính và do chính cửa sổ overlay gọi: không hủy cửa sổ ngay trong lệnh (dễ treo app),
            // để luồng riêng làm sau khi lệnh đã trả lời xong
            let a = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                for (label, w) in a.webview_windows() {
                    if label.starts_with("overlay") {
                        let _ = w.destroy();
                    }
                }
            });
        }
        "clear-unread" => set_one(&app, "unread", json!(0)),
        "send" => return net::send(&app, &msg),
        "net-reconnect" => net::connect(&app),
        "autostart-get" => {
            use tauri_plugin_autostart::ManagerExt;
            return json!({ "ok": true, "on": app.autolaunch().is_enabled().unwrap_or(false) });
        }
        "autostart-set" => {
            use tauri_plugin_autostart::ManagerExt;
            let want = msg["on"].as_bool().unwrap_or(false);
            let r = if want { app.autolaunch().enable() } else { app.autolaunch().disable() };
            return json!({ "ok": r.is_ok(), "on": app.autolaunch().is_enabled().unwrap_or(false) });
        }
        _ => {}
    }
    json!({ "ok": true })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .invoke_handler(tauri::generate_handler![store_get, store_set, bg_message])
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let _ = fs::create_dir_all(&dir);
            let path = dir.join("store.json");
            let store = fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok()).unwrap_or_default();
            app.manage(Core {
                store: Mutex::new(store),
                path,
                wake: (Mutex::new(()), Condvar::new()),
                tray: Mutex::new(None),
                seed: Mutex::new((now_ms() as u64) | 1),
                overlay_n: Mutex::new(0),
                net: net::NetState::default(),
            });
            let h = app.handle().clone();
            {
                let hp = h.clone();
                std::panic::set_hook(Box::new(move |info| dbg(&hp, &format!("PANIC: {info}"))));
            }
            dbg(&h, "app start");
            build_tray(&h)?;
            if running(&h) {
                start(&h);
            }
            net::connect(&h);
            spawn_scheduler(h.clone());
            // theo dõi treo: mỗi 15s nhờ luồng chính ghi một dòng; nếu 15s sau chưa ghi thì luồng chính đang kẹt
            {
                let hw = h.clone();
                std::thread::spawn(move || {
                    use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
                    loop {
                        std::thread::sleep(Duration::from_secs(15));
                        let ok = Arc::new(AtomicBool::new(false));
                        let (ok2, h2) = (ok.clone(), hw.clone());
                        let _ = hw.run_on_main_thread(move || {
                            ok2.store(true, Ordering::SeqCst);
                            let _ = &h2;
                        });
                        std::thread::sleep(Duration::from_secs(15));
                        if !ok.load(Ordering::SeqCst) {
                            dbg(&hw, "WATCHDOG: luồng chính không phản hồi 15s (đang treo)");
                        }
                    }
                });
            }
            // mở cùng máy (--hidden): chạy nền ở khay, không hiện cửa sổ
            if !std::env::args().any(|a| a == "--hidden") {
                open_settings(&h);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Bubu")
        .run(|app, event| match event {
            // đóng cửa sổ cuối cùng thì app vẫn chạy ở tray; chỉ "Thoát" mới tắt hẳn
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
            // bấm icon Dock khi không còn cửa sổ nào -> mở lại cài đặt
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows, .. } => {
                if !has_visible_windows {
                    open_settings(app);
                }
            }
            _ => {}
        });
}
