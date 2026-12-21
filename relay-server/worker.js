// Bubu Relay - Cloudflare Worker + Durable Object (mỗi "phòng" = 1 Durable Object)
// Chuyển tiếp tin nhắn {text, scene, from} cho người khác trong phòng.
// Hộp thư tạm: giữ tối đa MAX_LOG tin gần nhất trong TTL (24 giờ); người đang offline sẽ nhận lại khi vào phòng.
// Khi phòng trống và mọi tin đã đến ít nhất một người khác thì xóa sạch dữ liệu của phòng ngay.
// Cả text và scene đều tùy chọn nhưng phải có ít nhất một.

const ROOM_RE = /^[a-z0-9-]{8,48}$/;
const CID_RE = /^[a-z0-9]{8,32}$/;       // mã định danh máy (ngẫu nhiên, mỗi lần cài extension)
const SCENE_RE = /^[a-z0-9_-]{1,32}$/i;
const FX = new Set(["up", "run", "bounce", "wiggle", "random"]);   // kiểu xuất hiện được phép
const POS = new Set(["br", "bl", "tr", "tl", "c"]);   // vị trí: 4 góc + giữa màn hình
const SND_RE = /^[^\/\\\u0000-\u001f]{1,80}\.(wav|mp3|ogg)$/i;   // tên file âm thanh trong thư mục audio/ của app
const SZ = new Set(["s", "m", "l", "xl"]);                  // kích cỡ
const MAX_LOG = 20;
const TTL = 24 * 3600 * 1000;            // 24 giờ
const RID_RE = /^[a-z0-9]{8,24}$/;       // mã của một lời nhắc hẹn giờ
const MAX_AHEAD = 8 * 24 * 3600 * 1000;  // chỉ hẹn trước tối đa 8 ngày
const VERSION = 2;                       // 2 = có lời nhắc hẹn giờ (at, rid) và hủy hẹn (t: "cancel")
const expires = (m) => Math.max(m.ts, m.at || 0) + TTL;   // lời nhắc hẹn giờ được giữ đến 24 giờ sau giờ hẹn

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response("Bubu relay is running.");
    if (url.pathname !== "/ws") return new Response("Not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });

    // chỉ cho extension Chrome và app desktop BuDu (Origin tauri://localhost) kết nối; trang web thường bị chặn
    const origin = req.headers.get("Origin") || "";
    if (!origin.startsWith("chrome-extension://") && origin !== "tauri://localhost") return new Response("Forbidden", { status: 403 });

    const room = (url.searchParams.get("room") || "").toLowerCase();
    if (!ROOM_RE.test(room)) return new Response("Bad room", { status: 400 });

    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
  },
};

export class Room {
  constructor(state) {
    this.state = state;
    // ping/pong tự trả lời, không đánh thức Durable Object
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async load() {
    const d = (await this.state.storage.get("data")) || { seq: 0, log: [], seen: {} };
    const now = Date.now();
    d.log = d.log.filter((m) => expires(m) >= now);
    return d;
  }
  async save(d) {
    await this.state.storage.put("data", d);
    await this.state.storage.setAlarm(Date.now() + TTL + 1000);
  }
  async alarm() {                       // dọn dữ liệu hết hạn
    const d = await this.load();
    if (!d.log.length) await this.state.storage.deleteAll();
    else { await this.state.storage.put("data", d); await this.state.storage.setAlarm(Math.min(...d.log.map(expires)) + 1000); }
  }

  async fetch(req) {
    const c = new URL(req.url).searchParams.get("cid") || "";
    const cid = CID_RE.test(c) ? c : "";
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ last: 0, cid });

    if (cid) {                          // gửi các tin người này chưa nhận
      const d = await this.load();
      const seen = d.seen[cid] || 0;
      const msgs = d.log.filter((m) => m.seq > seen && m.cid !== cid).map(({ cid: _c, ...m }) => m);
      if (msgs.length) {
        server.send(JSON.stringify({ t: "history", msgs }));
        const ids = new Set(msgs.map((m) => m.seq));
        for (const m of d.log) if (ids.has(m.seq)) m.got = true;   // đã giao cho người này
      }
      d.seen[cid] = d.seq;
      await this.save(d);
    }
    this.presence();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > 800) return;
    let m;
    try { m = JSON.parse(msg); } catch { return; }
    if (m.t === "cancel") return this.cancel(ws, m.rid);
    if (m.t !== "signal") return;
    const hasScene = typeof m.scene === "string" && m.scene !== "";
    if (hasScene && !SCENE_RE.test(m.scene)) return;
    const scene = hasScene ? m.scene.toLowerCase() : "";
    const text = typeof m.text === "string" ? m.text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 140) : "";
    if (!scene && !text) return;
    const fx = FX.has(m.fx) ? m.fx : "";
    const pos = POS.has(m.pos) ? m.pos : "";
    const sz = SZ.has(m.sz) ? m.sz : "";
    const snd = typeof m.snd === "string" && SND_RE.test(m.snd) ? m.snd : "";

    const a = ws.deserializeAttachment() || {};
    const now = Date.now();
    // lời nhắc hẹn giờ: chuyển ngay, máy người nhận tự giữ và hiện đúng giờ
    const timed = m.at != null;
    if (timed && !(Number.isInteger(m.at) && m.at > now - TTL && m.at < now + MAX_AHEAD && typeof m.rid === "string" && RID_RE.test(m.rid))) return;
    const when = timed ? { at: m.at, rid: m.rid } : {};
    if (now - (a.last || 0) < 1000) return;          // tối đa 1 tin / giây / người
    ws.serializeAttachment({ ...a, last: now });

    const from = typeof m.from === "string" ? m.from.slice(0, 20) : "";
    const d = await this.load();
    const seq = ++d.seq;
    const out = JSON.stringify({ t: "signal", seq, ts: now, scene, text, from, fx, pos, sz, snd, ...when });
    const got = this.broadcast(ws, a.cid, out, d, seq);
    if (a.cid) {
      d.log.push({ seq, ts: now, cid: a.cid, scene, text, from, fx, pos, sz, snd, ...when, got });
      d.log = d.log.slice(-MAX_LOG);
      d.seen[a.cid] = seq;
    }
    await this.save(d);
  }

  // gửi cho mọi người khác trong phòng; trả về true nếu có ít nhất một người nhận
  broadcast(ws, cid, out, d, seq) {
    let got = false;
    for (const s of this.state.getWebSockets()) {
      if (s === ws) continue;
      const sc = (s.deserializeAttachment() || {}).cid;
      if (cid && sc === cid) continue;               // cùng máy (kết nối cũ/trùng) không nhận lại tin của chính mình
      try { s.send(out); } catch { continue; }
      got = true;
      if (sc) d.seen[sc] = seq;                      // người đang online đã nhận
    }
    return got;
  }

  // hủy một lời nhắc hẹn giờ: chưa ai nhận thì bỏ khỏi hộp thư, đã nhận thì báo cho máy kia gỡ
  async cancel(ws, rid) {
    if (typeof rid !== "string" || !RID_RE.test(rid)) return;
    const a = ws.deserializeAttachment() || {};
    const now = Date.now();
    if (now - (a.lastCancel || 0) < 300) return;     // giới hạn riêng: hủy ngay sau khi gửi vẫn phải được nhận
    ws.serializeAttachment({ ...a, lastCancel: now });
    const d = await this.load();
    const i = d.log.findIndex((m) => m.rid === rid && m.t !== "cancel" && !m.got);
    if (i >= 0) d.log.splice(i, 1);
    const seq = ++d.seq;
    const got = this.broadcast(ws, a.cid, JSON.stringify({ t: "cancel", seq, ts: now, rid }), d, seq);
    if (a.cid) {
      if (i < 0) { d.log.push({ t: "cancel", seq, ts: now, cid: a.cid, rid, got }); d.log = d.log.slice(-MAX_LOG); }
      d.seen[a.cid] = seq;
    }
    await this.save(d);
  }

  async webSocketClose(ws) { this.presence(ws); await this.cleanup(ws); }
  async webSocketError(ws) { this.presence(ws); await this.cleanup(ws); }

  // phòng trống và mọi tin đã đến người nhận -> xóa sạch (không để lại gì trên máy chủ)
  async cleanup(exclude) {
    if (this.state.getWebSockets().some((s) => s !== exclude)) return;
    const d = await this.load();
    if (d.log.every((m) => m.got)) {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
    }
  }

  presence(exclude) {
    const all = this.state.getWebSockets().filter((s) => s !== exclude);
    const msg = JSON.stringify({ t: "presence", n: all.length, v: VERSION });
    for (const s of all) { try { s.send(msg); } catch {} }
  }
}
