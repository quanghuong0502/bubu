importScripts("dev-reload.js"); // tự reload khi sửa mã (chỉ bản unpacked)
importScripts("library.js");
try { indexedDB.deleteDatabase("bubu"); } catch (e) {}   // dọn dữ liệu của tính năng "tự thêm GIF" cũ (đã bỏ)    // thư viện GIF + lời nhắn + lịch nhắc (người dùng chỉnh được trong mục Thư viện / Lịch nhắc)
// Kublach Assistant - service worker (tray + timer logika iz assistant.py)

const DEFAULT_SERVER = "https://bubu-relay.love-bubu.workers.dev";
const DEFAULTS = {
  character: "Bubu", interval: 60, show_secs: 5, sound: true,
  language: null, random: false, interval_max: 120, sched_on: true,
  server: DEFAULT_SERVER, room: "", nick: "", dnd: false,
  pos: "br", size: "m",               // vị trí và kích cỡ nhân vật trên màn hình này
};

// ---------- postavke / stanje ----------
async function getCfg() {
  const { config } = await chrome.storage.local.get("config");
  const cfg = { ...DEFAULTS, ...(config || {}) };
  if (!cfg.server || /kublach-relay/.test(cfg.server)) cfg.server = DEFAULT_SERVER;   // trống hoặc địa chỉ cũ -> mặc định
  return cfg;
}
async function setCfg(patch) {
  const cfg = { ...(await getCfg()), ...patch };
  await chrome.storage.local.set({ config: cfg });
  return cfg;
}
async function getState() {
  const { state } = await chrome.storage.local.get("state");
  return { running: false, nextTime: null, lastScene: null, ...(state || {}) };
}
async function setState(patch) {
  const st = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state: st });
  return st;
}


// ---------- timer ----------
async function start() {
  await chrome.alarms.clear("tick");
  const cfg = await getCfg();
  const a = Math.max(1, +cfg.interval || 1);
  let secs;
  if (cfg.random) {
    const b = Math.max(1, +cfg.interval_max || 1);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    secs = lo * 60 + Math.floor(Math.random() * (hi * 60 - lo * 60 + 1));
  } else secs = a * 60;
  const when = Date.now() + secs * 1000;
  await chrome.alarms.create("tick", { when });
  await setState({ running: true, nextTime: when, total: secs * 1000 });
  refreshMenu();
}
async function stop() {
  await chrome.alarms.clear("tick");
  await setState({ running: false, nextTime: null });
  refreshMenu();
}
chrome.alarms.onAlarm.addListener(async (al) => {
  if (al.name === "tick") { await show(); await start(); }
  else if (al.name === "net-check") { if (!ws) connect(); }
  else if (al.name === "sched") { runSchedule(); runFriendReminders(); }
  else if (al.name === "fremind") runFriendReminders();
});

// ---------- lịch nhắc cố định ----------
let schedBusy = false;
async function runSchedule(now = new Date()) {
  if (schedBusy) return;
  schedBusy = true;
  try {
    if (!(await getState()).running) return;               // công tắc "Tự xuất hiện" tắt thì lịch cố định cũng im
    if ((await getCfg()).sched_on === false) return;       // công tắc "Nhắc theo lịch" tắt
    const { schedule } = await LIB.catalog();
    if (!schedule.days.includes(now.getDay())) return;
    const pad = (n) => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const { sched = {} } = await chrome.storage.local.get("sched");
    for (const slot of schedule.slots) {
      if (!slot.on) continue;
      const [h, m] = slot.at.split(":").map(Number);
      const late = nowMin - (h * 60 + m);
      const mark = `${today} ${slot.at}`;                   // gắn cả giờ: đổi giờ mốc thì tính là mốc mới
      if (late < 0 || late > LIB.GRACE_MIN || sched[slot.id] === mark) continue;
      sched[slot.id] = mark;
      await chrome.storage.local.set({ sched });          // đánh dấu trước để không nhắc trùng
      await show({ scene: slot.scene || undefined, text: slot.text || undefined, fx: "bounce" });
    }
  } finally { schedBusy = false; }
}

// ---------- hiện nhân vật ----------
// Lời nhắn mặc định khi gửi ảnh mà không gõ chữ: một câu riêng của ảnh, không có thì một câu chung
async function defaultTextFor(sceneId) {
  const cat = await LIB.catalog();
  return LIB.pickText(cat, cat.scenes.find((x) => x.id === String(sceneId).toLowerCase()));
}

// opts: scene (id), text, from, fx, pos, sz, friend
async function show(opts = {}) {
  const cfg = await getCfg();
  const cat = await LIB.catalog();
  const st = await getState();
  let scene = opts.scene ? cat.scenes.find((x) => x.id === String(opts.scene).toLowerCase()) : null;
  if (!scene) {                          // không chỉ định, hoặc ảnh không còn tồn tại -> chọn ngẫu nhiên
    const usable = cat.scenes.filter((s) => !s.hidden);
    const choices = usable.filter((s) => s.id !== st.lastScene);
    const pool = choices.length ? choices : usable;
    scene = pool[Math.floor(Math.random() * pool.length)] || null;
    if (scene) await setState({ lastScene: scene.id });
  }
  const image = scene ? scene.url : null;

  const message = opts.text || LIB.pickText(cat, scene);
  const FX = ["up", "run", "bounce", "wiggle"];
  // tin bạn bè không chỉ định kiểu -> "up"; nhắc tự động hoặc "random" -> ngẫu nhiên
  const fx = FX.includes(opts.fx) ? opts.fx
    : (opts.fx === "random" || !opts.friend) ? FX[Math.floor(Math.random() * FX.length)] : "up";
  const POSS = ["br", "bl", "tr", "tl", "c"], SZS = ["s", "m", "l", "xl"];
  // ưu tiên lựa chọn của người gửi (nếu có), nếu không thì dùng cài đặt của máy này
  const pos = POSS.includes(opts.pos) ? opts.pos : POSS.includes(cfg.pos) ? cfg.pos : "br";
  const sz = SZS.includes(opts.sz) ? opts.sz : SZS.includes(cfg.size) ? cfg.size : "m";
  const payload = {
    type: "kublach-show",
    character: cat.character,
    message,
    image,
    from: opts.from || "",
    fx, pos, sz,
    remind: !!opts.remind,              // lời nhắc bạn bè hẹn giờ: có thêm nút "Xong"
    reply: !!opts.friend,               // hiện nút phản hồi nhanh khi tin đến từ bạn bè
    gifIcon: chrome.runtime.getURL("characters/Bubu/icons/dance.png"),   // icon nút GIF trong bong bóng
    sendIcon: chrome.runtime.getURL("characters/Bubu/icons/happy.png"),  // icon nút gửi trong bong bóng
    scenes: opts.friend ? cat.scenes.filter((s) => !s.hidden).map((s) => ({ id: s.id, label: s.label, thumb: s.thumb })) : undefined,   // lưới GIF để người nhận chọn gửi lại
    seconds: Math.max(3, +cfg.show_secs || 5, opts.friend ? 8 : 0, opts.remind ? 20 : 0, opts.text ? Math.min(20, 4 + Math.ceil(opts.text.length / 12)) : 0),
  };

  const shown = await deliver(payload);
  if (!shown) {
    chrome.notifications.create({
      type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: "BuDu", message,
    });
  }
  if (cfg.sound) {
    const pick = typeof opts.snd === "string" && cat.sounds.some((x) => x.file === opts.snd) ? LIB.soundPath(opts.snd) : null;   // người gửi chọn âm riêng (nếu máy này có file đó)
    const snd = pick || (scene && scene.sound) || cat.defaultSound;
    if (snd) playSound(chrome.runtime.getURL(snd));
  }
}

async function deliver(payload) {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  for (const tab of tabs) {
    if (!tab.id || !/^(https?|file):/.test(tab.url || "")) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tab.id, payload);
      return true;
    } catch (e) { /* stranica ne dopušta ubacivanje */ }
  }
  return false;
}

// ---------- zvuk (offscreen dokument, radi bez korisničkog klika) ----------
async function playSound(url) {
  try {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: ["AUDIO_PLAYBACK"], justification: "Play assistant sound",
      });
    }
    chrome.runtime.sendMessage({ type: "kublach-play", url });
  } catch (e) { console.warn("Sound error:", e); }
}

// ---------- "tray" izbornik (desni klik na ikonu) ----------
// Isti izbornik kao pystray: Show now, Character, Language, Randomly, Sound, Pause/Continue, Settings
let menuChain = Promise.resolve();
function refreshMenu() {
  menuChain = menuChain.then(buildMenu).catch((e) => console.warn("Menu error:", e));
  return menuChain;
}
async function buildMenu() {
  const cfg = await getCfg(), st = await getState();

  await chrome.contextMenus.removeAll();
  const mk = (o) => chrome.contextMenus.create({ contexts: ["action"], ...o });
  mk({ id: "show", title: "Hiện ngay" });
  mk({ id: "sep1", type: "separator" });
  mk({ id: "sep2", type: "separator" });
  mk({ id: "random", type: "checkbox", title: "Ngẫu nhiên", checked: !!cfg.random });
  mk({ id: "sound", type: "checkbox", title: "Âm thanh", checked: !!cfg.sound });
  mk({ id: "sched", type: "checkbox", title: "Nhắc theo lịch", checked: cfg.sched_on !== false });
  mk({ id: "toggle", title: st.running ? "Tắt tự xuất hiện" : "Bật tự xuất hiện" });
  mk({ id: "settings", title: "Cài đặt" });
}
chrome.contextMenus.onClicked.addListener(async (info) => {
  const id = String(info.menuItemId);
  const cfg = await getCfg(), st = await getState();
  if (id === "show") show();
  else if (id === "random") { await setCfg({ random: !cfg.random }); if (st.running) await start(); }
  else if (id === "sound") await setCfg({ sound: !cfg.sound });
  else if (id === "sched") await setCfg({ sched_on: cfg.sched_on === false });
  else if (id === "toggle") st.running ? await stop() : await start();
  else if (id === "settings") await openUI();
  refreshMenu();
});

// ---------- mở giao diện trong tab riêng (thay cho popup) ----------
async function openUI() {
  const url = chrome.runtime.getURL("popup.html");
  const [tab] = await chrome.tabs.query({ url });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}
chrome.action.onClicked.addListener(() => { openUI(); });

// ---------- poruke iz popup.html ----------
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  (async () => {
    if (msg.cmd === "start") { if (msg.config) await setCfg(msg.config); await start(); }
    else if (msg.cmd === "stop") await stop();
    else if (msg.cmd === "show") await show();
    else if (msg.cmd === "simulate") {           // mô phỏng một tin từ bạn bè, đi đúng đường xử lý tin thật
      await receiveSignal({ t: "signal", from: "Bạn", text: SIM_TEXTS[Math.floor(Math.random() * SIM_TEXTS.length)], ts: Date.now() });
      return reply({ ok: true });
    }
    else if (msg.cmd === "net-reconnect") { retry = 0; await connect(); }
    else if (msg.cmd === "send") {
      const cfg = await getCfg();
      const scene = typeof msg.scene === "string" ? msg.scene : "";
      const fx = ["up", "run", "bounce", "wiggle", "random"].includes(msg.fx) ? msg.fx : "";
      const pos = ["br", "bl", "tr", "tl", "c"].includes(msg.pos) ? msg.pos : "";
      const sz = ["s", "m", "l", "xl"].includes(msg.sz) ? msg.sz : "";
      let text = typeof msg.text === "string" ? msg.text.trim().slice(0, 140) : "";
      if (!text && /^[a-z0-9_-]{1,32}$/i.test(scene)) text = (await defaultTextFor(scene)).slice(0, 140);
      const valid = (!scene || /^[a-z0-9_-]{1,32}$/i.test(scene)) && (scene || text);
      if (!(ws && ws.readyState === 1 && valid)) return reply({ ok: false });
      const timed = msg.at != null;              // lời nhắc hẹn giờ
      if (timed && !(Number.isInteger(msg.at) && msg.at > Date.now() && msg.at < Date.now() + MAX_AHEAD)) return reply({ ok: false, err: "time" });
      if (timed && !(((await chrome.storage.local.get("net")).net || {}).v >= 2)) return reply({ ok: false, err: "server" });
      const when = timed ? { at: msg.at, rid: randomId() } : {};
      const cat0 = await LIB.catalog();
      const snd = typeof msg.snd === "string" && cat0.sounds.some((x) => x.file === msg.snd) ? msg.snd : "";   // âm chọn riêng khi gửi ("" = theo GIF)
      ws.send(JSON.stringify({ t: "signal", scene, text, from: cfg.nick || "", fx, pos, sz, snd, ...when }));
      await addChat({ me: true, from: cfg.nick || "", text, scene, ...when });
      return reply({ ok: true });
    }
    else if (msg.cmd === "remind-cancel") return reply(await cancelReminder(String(msg.rid || "")));
    else if (msg.cmd === "preview") {            // xem thử một GIF trên trang web đang mở
      await show({ scene: msg.scene, fx: "up" });
      return reply({ ok: true });
    }
    else if (msg.cmd === "clear-unread") {
      await chrome.storage.local.set({ unread: 0 });
      chrome.action.setBadgeText({ text: "" });
      return reply({ ok: true });
    }
    else if (msg.cmd === "restart-if-running") { if ((await getState()).running) await start(); }
    refreshMenu();
    reply({ ok: true });
  })();
  return true;
});
chrome.storage.onChanged.addListener(refreshMenu);

// Mặc định TẮT tự xuất hiện (chỉ nhắc theo giờ cố định); nếu người dùng đã bật thì khôi phục
const resume = async () => { if ((await getState()).running) await start(); connect(); };
chrome.runtime.onInstalled.addListener(resume);
chrome.runtime.onStartup.addListener(resume);

refreshMenu();   // dohvat menija i kad se service worker probudi

// ---------- veza s prijateljem (WebSocket -> relay server) ----------
let ws = null, pingTimer = null, retry = 0;
const RID_RE = /^[a-z0-9]{8,24}$/, MAX_AHEAD = 8 * 24 * 3600 * 1000, MAX_REMINDERS = 50;

// Các lần đọc-rồi-ghi storage phải xếp hàng, nếu không chúng đè lên nhau
// (vd. "status: on" bị "online: 2" ghi đè về trạng thái cũ).
let writeQueue = Promise.resolve();
function serial(fn) {
  const run = writeQueue.then(fn);
  writeQueue = run.catch(() => {});
  return run;
}
const netSet = (patch) => serial(async () => {
  const { net } = await chrome.storage.local.get("net");
  await chrome.storage.local.set({ net: { ...(net || {}), ...patch } });
});
function closeWs() {
  clearInterval(pingTimer);
  if (ws) { const old = ws; ws = null; try { old.close(); } catch (e) {} }
}
function randomId() {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...crypto.getRandomValues(new Uint8Array(20))].map((x) => abc[x % abc.length]).join("");
}
// mã định danh máy (ngẫu nhiên, tạo một lần): để server biết tin nào máy này đã nhận
async function getCid() {
  const { cid } = await chrome.storage.local.get("cid");
  if (cid) return cid;
  const n = randomId();
  await chrome.storage.local.set({ cid: n });
  return n;
}
async function connect() {
  closeWs();
  const cfg = await getCfg();
  if (!cfg.server || !cfg.room) { await netSet({ status: "off", online: 0 }); return; }
  let url;
  try {
    const u = new URL(cfg.server);
    u.protocol = { "http:": "ws:", "https:": "wss:" }[u.protocol] || u.protocol;
    u.pathname = "/ws";
    u.search = "";
    u.searchParams.set("room", cfg.room);
    u.searchParams.set("cid", await getCid());
    url = u.toString();
  } catch (e) { await netSet({ status: "off", online: 0 }); return; }

  await netSet({ status: "connecting" });
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    netSet({ status: "on" });
    pingTimer = setInterval(() => { try { sock.send("ping"); } catch (e) {} }, 20000);
  };
  sock.onmessage = (e) => onNet(e.data);
  sock.onclose = () => {
    if (ws !== sock) return;           // zatvoreno namjerno
    ws = null; clearInterval(pingTimer);
    netSet({ status: "off", online: 0 });
    retry++;
    setTimeout(() => { if (!ws) connect(); }, Math.min(30, 2 ** retry) * 1000);
  };
  sock.onerror = () => {};
}
const addChat = (entry) => serial(async () => {
  let { chat = [] } = await chrome.storage.local.get("chat");
  if (entry.rid) chat = chat.filter((c) => c.rid !== entry.rid);     // lời nhắc hẹn giờ chỉ có một dòng
  chat.push({ ...entry, ts: entry.ts || Date.now() });
  chat.sort((a, b) => a.ts - b.ts);
  await chrome.storage.local.set({ chat: chat.slice(-30) });
});
// kiểm tra và làm sạch một tin nhận từ máy chủ
function cleanMsg(d) {
  if (!d || typeof d !== "object") return null;
  const scene = typeof d.scene === "string" && /^[a-z0-9_-]{1,32}$/.test(d.scene) ? d.scene : "";
  const text = typeof d.text === "string" ? d.text.slice(0, 140) : "";
  if (!scene && !text) return null;
  return { scene, text, from: typeof d.from === "string" ? d.from.slice(0, 20) : "",
           fx: ["up", "run", "bounce", "wiggle", "random"].includes(d.fx) ? d.fx : "",
           pos: ["br", "bl", "tr", "tl", "c"].includes(d.pos) ? d.pos : "",
           sz: ["s", "m", "l", "xl"].includes(d.sz) ? d.sz : "",
           snd: typeof d.snd === "string" && d.snd.length <= 80 && !/[\/\\]/.test(d.snd) ? d.snd : "",
           ts: Number.isFinite(d.ts) ? d.ts : Date.now(),
           ...(Number.isInteger(d.at) && d.at > 0 && d.at < Date.now() + MAX_AHEAD && RID_RE.test(d.rid) ? { at: d.at, rid: d.rid } : {}) };
}

// ---------- lời nhắc bạn bè hẹn giờ ----------
// Máy này giữ lời nhắc trong storage "freminds" và tự hiện đúng giờ, không cần người gửi còn online.
const keepReminder = (m) => serial(async () => {
  const { freminds = [] } = await chrome.storage.local.get("freminds");
  if (freminds.some((x) => x.rid === m.rid)) return;
  freminds.push(m);
  freminds.sort((a, b) => a.at - b.at);
  await chrome.storage.local.set({ freminds: freminds.slice(0, MAX_REMINDERS) });
});
async function runFriendReminders() {
  const { due, next } = await serial(async () => {
    const { freminds = [] } = await chrome.storage.local.get("freminds");
    const now = Date.now(), due = freminds[0] && freminds[0].at <= now ? freminds[0] : null;
    if (due) await chrome.storage.local.set({ freminds: freminds.slice(1) });   // bỏ ra trước để không nhắc trùng
    const rest = due ? freminds.slice(1) : freminds;
    return { due, next: rest[0] ? Math.max(rest[0].at, now + 30000) : 0 };      // nhiều lời nhắc cùng giờ: hiện lần lượt
  });
  if (next) await chrome.alarms.create("fremind", { when: next });
  else await chrome.alarms.clear("fremind");
  if (!due) return;
  // đến giờ tin mới xuất hiện trong khung chat của người nhận
  await addChat({ me: false, from: due.from, text: due.text, scene: due.scene, at: due.at, rid: due.rid });
  await bumpUnread(1);
  // không làm phiền, hoặc mở máy trễ quá 24 giờ: chỉ báo ở mục Nhắn tin
  if ((await getCfg()).dnd || Date.now() - due.at > 24 * 3600 * 1000) return;
  const t = new Date(due.at), pad = (n) => String(n).padStart(2, "0");
  await show({ ...due, from: `${due.from || "Bạn bè"} · hẹn ${pad(t.getHours())}:${pad(t.getMinutes())}`, friend: true, remind: true });
}
const markCancelled = (rid) => serial(async () => {
  const { freminds = [], chat = [] } = await chrome.storage.local.get(["freminds", "chat"]);
  await chrome.storage.local.set({
    freminds: freminds.filter((x) => x.rid !== rid),
    chat: chat.map((c) => (c.rid === rid ? { ...c, cancelled: true } : c)),
  });
});
async function cancelReminder(rid) {
  if (!RID_RE.test(rid)) return { ok: false };
  const { freminds = [] } = await chrome.storage.local.get("freminds");
  const mine = freminds.some((x) => x.rid === rid);        // lời nhắc đang giữ ở máy này thì gỡ được cả khi offline
  const up = ws && ws.readyState === 1;
  if (!up && !mine) return { ok: false };
  if (up) ws.send(JSON.stringify({ t: "cancel", rid }));
  await markCancelled(rid);
  return { ok: true };
}
async function bumpUnread(k) {
  const n = await serial(async () => {
    const { unread = 0 } = await chrome.storage.local.get("unread");
    await chrome.storage.local.set({ unread: unread + k });
    return unread + k;
  });
  chrome.action.setBadgeBackgroundColor({ color: "#ee8aa0" });
  chrome.action.setBadgeText({ text: String(n) });
}
async function onNet(data) {
  let d;
  try { d = JSON.parse(data); } catch (e) { return; }      // "pong" i sl.
  if (d.t === "presence") netSet({ online: +d.n || 0, v: +d.v || 1 });
  else if (d.t === "cancel" && RID_RE.test(d.rid)) await markCancelled(d.rid);
  else if (d.t === "history" && Array.isArray(d.msgs)) {
    // tin nhận lúc offline: đưa hết vào chat, chỉ hiện nhân vật cho tin mới nhất
    const list = d.msgs.map(cleanMsg).filter(Boolean).slice(-20);
    if (!list.length) {
      for (const c of d.msgs) if (c && c.t === "cancel" && RID_RE.test(c.rid)) await markCancelled(c.rid);
      return;
    }
    const plain = list.filter((m) => !m.at);
    for (const m of plain) await addChat({ me: false, from: m.from, text: m.text, scene: m.scene, ts: m.ts });
    for (const m of list) if (m.at) await keepReminder(m);      // hẹn giờ: giữ ẩn, đến giờ mới hiện
    for (const c of d.msgs) if (c && c.t === "cancel" && RID_RE.test(c.rid)) await markCancelled(c.rid);
    runFriendReminders();
    if (!plain.length) return;
    await bumpUnread(plain.length);
    if ((await getCfg()).dnd) return;
    const last = plain[plain.length - 1];
    show({ scene: last.scene, text: last.text, from: last.from, fx: last.fx, pos: last.pos, sz: last.sz, snd: last.snd, friend: true });
  }
  else if (d.t === "signal") await receiveSignal(d);
}

// tin từ bạn bè (dùng chung cho tin thật và tin mô phỏng)
async function receiveSignal(d) {
  const m = cleanMsg(d);
  if (!m) return;
  if (m.at) { await keepReminder(m); return runFriendReminders(); }   // hẹn giờ: giữ ẩn, đến giờ mới hiện (cả trong chat)
  await addChat({ me: false, from: m.from, text: m.text, scene: m.scene });
  await bumpUnread(1);
  if ((await getCfg()).dnd) return;               // vẫn lưu tin, chỉ không hiện lên màn hình
  show({ scene: m.scene, text: m.text, from: m.from, fx: m.fx, pos: m.pos, sz: m.sz, snd: m.snd, friend: true });
}
const SIM_TEXTS = ["Nhớ bạn quá!", "Nhớ uống nước nha 💧", "Hôm nay bạn ổn không?", "Đi ngủ sớm đi nhé 🌙", "Cố lên, bạn làm được mà!"];
chrome.alarms.create("sched", { periodInMinutes: 1 });       // kiểm tra lịch nhắc cố định mỗi phút
runSchedule();
runFriendReminders();
chrome.alarms.create("net-check", { periodInMinutes: 1 });   // budi service worker i vraća vezu
connect();
