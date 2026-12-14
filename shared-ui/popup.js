const DEFAULT_SERVER = "https://bubu-relay.love-bubu.workers.dev";
const DEFAULTS = { character: "Bubu", interval: 60, show_secs: 5, sound: true, language: null, random: false,
  interval_max: 120, sched_on: true, server: DEFAULT_SERVER, room: "", nick: "", dnd: false, fx: "up",
  pos: "br", size: "m", send_pos: "", send_size: "", send_sound: "", self: "anh", call: "bé" };
const ROOM_RE = /^[a-z0-9-]{8,48}$/;
const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m);
let cfg, cat, state = {}, net = {}, chat = [], picked = "";

const sceneById = (id) => cat.scenes.find((x) => x.id === String(id || "").toLowerCase());
const sceneImg = (sc) => mk("img", { src: sc.thumb, alt: sc.label, draggable: false, loading: "lazy", decoding: "async" });
async function reloadCatalog() {
  cat = await LIB.catalog();
  cfg.character = cat.character;
  if (picked && !sceneById(picked)) picked = "";
  renderStrip(); renderChat();
  document.dispatchEvent(new CustomEvent("catalog"));
}

const clamp = (v, lo, hi, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const stem = (f) => f.replace(/\.[^.]+$/, "");

async function save(patch, restart = false) {
  cfg = { ...cfg, ...patch };
  await chrome.storage.local.set({ config: cfg });
  if (restart) debounce("restart", () => send({ cmd: "restart-if-running" }), 400);
}
const timers = {};
function debounce(k, fn, ms) { clearTimeout(timers[k]); timers[k] = setTimeout(fn, ms); }
const reconnect = () => debounce("net", () => send({ cmd: "net-reconnect" }), 600);
const mk = (tag, props = {}, text) => Object.assign(document.createElement(tag), props, text != null ? { textContent: text } : {});
const setIfIdle = (el, v) => { if (document.activeElement !== el) el.value = v; };

/* ---------- render: reminders ---------- */
function updateStatus() {
  const card = $("statusCard"), name = cfg.character;
  card.classList.toggle("paused", !state.running);
  if (!state.running || !state.nextTime) {
    $("sub").textContent = cfg.sched_on !== false ? "Chỉ nhắc theo lịch" : "Đã tắt";
    $("statusLabel").textContent = `${name} đang nghỉ (nhắc định kỳ đang tắt)`;
    $("statusValue").textContent = "Tạm dừng";
    $("bar").style.width = "0%";
    return;
  }
  $("sub").textContent = "Đang chạy";
  if (cfg.random) {
    $("statusLabel").textContent = `${name} sẽ xuất hiện bất ngờ`;
    $("statusValue").textContent = "Bất ngờ!";
    $("bar").style.width = "100%";
    return;
  }
  const left = Math.max(0, state.nextTime - Date.now()), s = Math.ceil(left / 1000);
  $("statusLabel").textContent = `${name} xuất hiện sau`;
  $("statusValue").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const total = state.total || cfg.interval * 60000;
  $("bar").style.width = Math.min(100, Math.max(0, (1 - left / total) * 100)) + "%";
}
function pickMascot() {
  const sc = cat.scenes.filter((x) => !x.hidden);
  if (sc.length) $("mascot").src = sc[Math.floor(Math.random() * sc.length)].url;
}

/* ---------- render: friend ---------- */
function renderNet() {
  const set = cfg.server && cfg.room;
  const st = !set ? "unset" : net.status || "off";
  let dotCls = "", title;
  if (st === "unset") title = "Offline";
  else if (st === "connecting") { dotCls = "wait"; title = "Offline"; }
  else if (st === "on") {
    const friend = (net.online || 0) >= 2;
    dotCls = friend ? "on" : "";
    title = friend ? "Online" : "Offline";
  } else { dotCls = "off"; title = "Offline"; }
  // cùng một trạng thái hiện ở tab Nhắn tin và tab Kết nối
  document.querySelectorAll(".net").forEach((card) => {
    card.querySelector(":scope > .dot").className = "dot" + (dotCls ? " " + dotCls : "");
    card.querySelector(":scope > div > strong").textContent = title;
  });
  $("netRetry").hidden = st !== "off";
  renderComposer(); renderChat();
}
let chatSig = "";
function renderChat() {
  const box = $("chat");
  const sig = JSON.stringify(chat) + "|" + !!(cfg.server && cfg.room);   // không đổi thì khỏi dựng lại (tránh giải mã lại hàng chục GIF)
  if (sig === chatSig && box.dataset.init === "1") return;
  chatSig = sig;
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  if (!chat.length) {
    const set = cfg.server && cfg.room;
    const e = mk("div", { className: "empty" }, set ? "Chưa có tin nhắn nào.\nViết gì đó cho bạn bè nhé!" : "Chưa kết nối với bạn bè.\nNhập mã phòng để bắt đầu nhắn tin.");
    e.style.whiteSpace = "pre-line";
    if (!set) { const b = mk("button", { type: "button", className: "btn accent" }, "Thiết lập kết nối"); b.onclick = () => document.dispatchEvent(new CustomEvent("goto", { detail: "conn" })); e.append(document.createElement("br"), b); }
    box.replaceChildren(e);
    return;
  }
  box.replaceChildren(...chat.map((m) => {
    const d = mk("div", { className: "msg" + (m.me ? " me" : "") });
    const t = new Date(m.ts), hh = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
    d.append(mk("span", { className: "who" }, `${m.me ? "Bạn" : (m.from || "Bạn bè")} · ${hh}`));
    if (m.scene && sceneById(m.scene)) d.append(sceneImg(sceneById(m.scene)));
    if (m.text) d.append(mk("div", { className: "bub" }, m.text));
    return d;
  }));
  // chỉ tin vừa đến mới có hiệu ứng trượt vào
  const prev = +(box.dataset.count || 0);
  if (box.dataset.init === "1" && chat.length > prev) box.lastElementChild?.classList.add("new");
  box.dataset.count = chat.length;
  if (stick || box.dataset.init !== "1") box.scrollTo({ top: box.scrollHeight, behavior: box.dataset.init === "1" && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
  box.dataset.init = "1";
}
// focus không kéo trang cuộn theo (preventScroll), tránh việc mở tab là trang tự trượt xuống đáy
const focusInput = () => $("msgText").focus({ preventScroll: true });
function renderStrip() {
  const sc = picked && sceneById(picked);
  $("attach").hidden = !sc;
  if (sc) { $("attachImg").src = sc.thumb; $("attachName").textContent = sc.label; }
  $("msgText").placeholder = !(cfg.server && cfg.room) ? "Thiết lập kết nối để nhắn tin"
    : sc ? "Thêm lời nhắn, hoặc bỏ trống để dùng lời nhắn có sẵn của ảnh" : "Nhập tin nhắn…";
  syncSend();
}
// thanh soạn tin: chưa thiết lập phòng thì làm mờ và không cho gõ
function renderComposer() {
  const ready = !!(cfg.server && cfg.room);
  $("sendCard").classList.toggle("off", !ready);
  $("msgText").disabled = !ready; $("gifBtn").disabled = !ready;
  renderStrip(); syncSend();
}
function updateCount() {
  const n = $("msgText").value.length, el = $("msgCount");
  el.hidden = n < 100; el.textContent = `${n}/140`; el.classList.toggle("limit", n >= 140);
  grow();
  syncSend();
}
// ô nhập tự cao theo nội dung (tối đa ~4 dòng), như Messenger
function grow() {
  const t = $("msgText");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 104) + "px";
}
// như Messenger: nút gửi mờ khi chưa có gì để gửi
function syncSend() {
  const ready = !!(cfg.server && cfg.room);
  $("sendBtn").disabled = !ready || !($("msgText").value.trim() || picked);
}
// bảng "Cách hiện trên máy bạn bè": popover nhỏ gắn với nút ở thanh soạn tin
function toggleOpts() {
  const pop = $("optsPop"), btn = $("optBtn");
  if (!pop.hidden) return closeOpts(true);
  window.scenePicker?.close(false);
  pop.hidden = false;
  const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(12, Math.min(r.left, innerWidth - w - 12)) + "px";
  if (r.top - 6 - h >= 12) { pop.style.top = ""; pop.style.bottom = innerHeight - r.top + 6 + "px"; }
  else { pop.style.bottom = ""; pop.style.top = Math.min(r.bottom + 6, Math.max(12, innerHeight - h - 12)) + "px"; }
  btn.setAttribute("aria-expanded", "true");
  pop.querySelector("select")?.focus({ preventScroll: true });
  document.addEventListener("pointerdown", optsOutside, true);
  addEventListener("resize", optsAway); addEventListener("blur", optsAway);
}
function closeOpts(restore) {
  const pop = $("optsPop"), btn = $("optBtn");
  if (pop.hidden) return;
  pop.hidden = true; btn.setAttribute("aria-expanded", "false");
  document.removeEventListener("pointerdown", optsOutside, true);
  removeEventListener("resize", optsAway); removeEventListener("blur", optsAway);
  if (restore) btn.focus();
}
const optsOutside = (e) => { if (!$("optsPop").contains(e.target) && !$("optBtn").contains(e.target)) closeOpts(false); };
const optsAway = () => closeOpts(false);
// cập nhật: kiểm tra -> "Cài đặt" -> Rust tải, cài, mở lại app (xem update_install trong main.rs)
function initUpdater() {
  const btn = $("updBtn"), info = $("updInfo");
  let cur = "", st = "idle";
  $("navSettings").hidden = false;                       // tab "Cài đặt" chỉ có trong app desktop
  const prog = $("updProg");
  // pct: số 0-100 = thanh đầy theo %, null = thanh chạy qua lại (chưa biết dung lượng), undefined = ẩn thanh
  const show = (s, text, label, busy, pct) => {
    st = s; info.textContent = text; btn.textContent = label; btn.disabled = !!busy;
    prog.hidden = pct === undefined;
    prog.classList.toggle("ind", pct === null);
    if (typeof pct === "number") { prog.style.setProperty("--p", pct + "%"); prog.setAttribute("aria-valuenow", pct); }
    else prog.removeAttribute("aria-valuenow");
  };
  const idle = (text) => show("idle", text, "Kiểm tra cập nhật");
  const check = async (quiet) => {
    show("checking", "Đang kiểm tra…", "Kiểm tra cập nhật", true);
    const r = await send({ cmd: "update-check" });
    if (r?.cur) { cur = r.cur; $("updVer").textContent = cur; }
    if (r && !r.ok) console.warn("update:", r.err);     // chi tiết kỹ thuật chỉ ghi vào console, không hiện cho người dùng
    if (!r?.ok) return idle(quiet ? "" : "Lỗi: không kiểm tra được cập nhật. Hãy thử lại sau.");
    if (r.available) return show("ready", `Có bản mới ${r.version}`, "Cập nhật ngay");
    idle("Bạn đang dùng bản mới nhất.");
  };
  btn.onclick = async () => {
    if (st === "idle") return check(false);
    if (st !== "ready") return;
    show("downloading", "Đang tải…", "Đang tải…", true, null);
    const r = await send({ cmd: "update-install" });
    if (!r?.ok) idle("Chưa cập nhật được, hãy thử lại.");
  };
  window.__TAURI__.event.listen("update-progress", (e) => {
    const p = e.payload || {};
    if (p.err) { console.warn("update:", p.err); return idle("Chưa cập nhật được, hãy thử lại."); }
    if (p.installing) return show("installing", "Đang cài, BuDu sẽ tự mở lại…", "Đang cài…", true, null);
    const pct = p.total ? Math.min(100, Math.round((p.got / p.total) * 100)) : null;
    show("downloading", pct === null ? "Đang tải…" : `Đang tải ${pct}%`, "Đang tải…", true, pct);
  });
  check(true);
}
// Âm thanh khi gửi: "Theo ảnh" (rỗng) = dùng âm của GIF đi kèm; chọn file = người nhận cũng nghe âm đó
function fillSendSound() {
  const el = $("sendSound"), files = cat.sounds.map((x) => x.file), key = files.join("|");
  if (el.dataset.key !== key) {
    el.replaceChildren(mk("option", { value: "" }, "Theo ảnh"), ...cat.sounds.map((x) => mk("option", { value: x.file }, x.label)));
    el.dataset.key = key;
  }
  el.value = files.includes(cfg.send_sound) ? cfg.send_sound : "";
}
async function sendNow() {
  const text = $("msgText").value.replace(/\s*\n\s*/g, " ").trim();
  const note = $("sendMsg");
  if (!text && !picked) { focusInput(); return; }
  const r = await send({ cmd: "send", scene: picked, text, fx: cfg.fx, pos: cfg.send_pos, sz: cfg.send_size, snd: cfg.send_sound || "" });
  if (r?.ok) {
    if (cfg.sound && document.documentElement.dataset.shell === "desktop") LIB.play(cat, cfg.send_sound && cat.sounds.some((x) => x.file === cfg.send_sound) ? { sound: LIB.soundPath(cfg.send_sound) } : cat.scenes.find((x) => x.id === picked));   // extension: background phát
    $("msgText").value = ""; picked = ""; note.hidden = true; renderStrip(); updateCount();
  } else {
    note.hidden = false; note.className = "note err";
    note.textContent = "Chưa kết nối — kiểm tra máy chủ và mã phòng.";
  }
}
function render() {
  setIfIdle($("interval"), cfg.interval);
  setIfIdle($("intervalMax"), cfg.interval_max);
  setIfIdle($("show"), cfg.show_secs);
  $("random").checked = cfg.random;
  $("sound").checked = cfg.sound;
  $("randHint").textContent = cfg.random ? `${Math.min(cfg.interval, cfg.interval_max)}–${Math.max(cfg.interval, cfg.interval_max)} phút` : "Bất ngờ";
  fillPron();
  $("rangeField").hidden = !cfg.random;
  $("run").checked = !!state.running;
  $("schedOn").checked = cfg.sched_on !== false;
  setIfIdle($("room"), cfg.room); setIfIdle($("nick"), cfg.nick); setIfIdle($("server"), cfg.server);
  $("dnd").checked = cfg.dnd;
  $("fx").value = cfg.fx || "up";
  $("sendPos").value = cfg.send_pos || ""; $("sendSize").value = cfg.send_size || "";
  fillSendSound();
  document.querySelectorAll("#posPick button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.pos === (cfg.pos || "br")));
  document.querySelectorAll("#sizePick button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.size === (cfg.size || "m")));
  updateStatus(); renderNet(); renderStrip(); renderChat();
}

/* ---------- xưng hô ---------- */
function fillPron() {
  const fill = (sel, list, cur) => {
    if (sel.options.length !== list.length) sel.replaceChildren(...list.map((v) => new Option(v, v)));
    if (document.activeElement !== sel) sel.value = list.includes(cur) ? cur : list[0];
  };
  fill($("pSelf"), LIB.SELF, cfg.self); fill($("pCall"), LIB.CALL, cfg.call);
  const s = $("pSelf").value, c = $("pCall").value;
  $("pPrev").textContent = `${s[0].toUpperCase() + s.slice(1)} nhớ ${c} nhiều lắm luôn á 🥺`;
}

/* ---------- init ---------- */
async function init() {
  cat = await LIB.catalog();
  const s = await chrome.storage.local.get(["config", "state", "net"]);
  cfg = { ...DEFAULTS, ...(s.config || {}) };
  if (!cfg.server || /kublach-relay/.test(cfg.server)) cfg.server = DEFAULT_SERVER;
  state = s.state || {}; net = s.net || {};
  chat = (await chrome.storage.local.get("chat")).chat || [];
  const unread = (await chrome.storage.local.get("unread")).unread || 0;
  cfg.character = cat.character;                   // chỉ có một nhân vật
  render(); pickMascot();
  document.dispatchEvent(new CustomEvent("catalog"));
  // tab có thể mở nền lâu: chỉ coi là đã đọc khi người dùng đang nhìn mục Bạn bè
  function markRead() { if (document.visibilityState === "visible" && !$("tab-friend").hidden) send({ cmd: "clear-unread" }); }
  $("sendBtn").onclick = sendNow;
  $("msgText").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); sendNow(); } });
  $("msgText").addEventListener("input", updateCount);
  $("gifBtn").onclick = () => {
    const b = $("gifBtn");
    if (b.getAttribute("aria-expanded") === "true") return window.scenePicker.close(true);
    closeOpts(false);
    window.scenePicker.open(b, picked, (o) => { picked = o.id; renderStrip(); focusInput(); }, { random: false });
  };
  $("attachX").onclick = () => { picked = ""; renderStrip(); focusInput(); };
  $("optBtn").onclick = toggleOpts;
  $("netRetry").onclick = () => send({ cmd: "net-reconnect" });
  $("optsPop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeOpts(true); } });

  const PAGES = ["remind", "sched", "lib", "friend", "conn", "settings"];
  const navBtns = [...document.querySelectorAll(".nav button")];
  const go = (name) => {
    navBtns.forEach((x) => x.setAttribute("aria-selected", x.dataset.tab === name));
    PAGES.forEach((p) => ($("tab-" + p).hidden = p !== name));
    localStorage.setItem("page", name);
    if (name === "friend") { document.querySelector(".content").scrollTop = 0;
      requestAnimationFrame(() => { $("chat").scrollTop = $("chat").scrollHeight; if (!$("msgText").disabled) focusInput(); }); markRead(); }
    else { closeOpts(false); window.scenePicker?.close(false); }
  };
  navBtns.forEach((b) => b.onclick = () => go(b.dataset.tab));
  document.addEventListener("goto", (e) => go(e.detail));
  // phím tắt kiểu app desktop: ⌘/Ctrl + 1..6 chuyển mục, ⌘/Ctrl + , mở Cài đặt
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const i = "123456".indexOf(e.key);
    if (i >= 0) { if (PAGES[i] === "settings" && $("navSettings").hidden) return; e.preventDefault(); go(PAGES[i]); }
    else if (e.key === ",") { e.preventDefault(); go($("navSettings").hidden ? "conn" : "settings"); }
  });
  const renderBadge = (n) => { $("navBadge").hidden = !n; $("navBadge").textContent = n > 99 ? "99+" : n; };
  renderBadge(unread);

  $("run").onchange = () => send({ cmd: $("run").checked ? "start" : "stop" });
  $("schedOn").onchange = () => save({ sched_on: $("schedOn").checked });
  $("random").onchange = async () => { await save({ random: $("random").checked }, true); render(); };
  $("sound").onchange = () => save({ sound: $("sound").checked });
  $("pSelf").onchange = () => save({ self: $("pSelf").value });
  $("pCall").onchange = () => save({ call: $("pCall").value });
  $("dnd").onchange = () => save({ dnd: $("dnd").checked });
  if (document.documentElement.dataset.shell === "desktop") initUpdater();   // chỉ app desktop mới có cập nhật tự động
  $("fx").onchange = () => save({ fx: $("fx").value });
  $("sendPos").onchange = () => save({ send_pos: $("sendPos").value });
  $("sendSize").onchange = () => save({ send_size: $("sendSize").value });
  $("sendSound").onchange = () => {
    const f = $("sendSound").value;
    save({ send_sound: f });
    if (f) LIB.play(cat, { sound: LIB.soundPath(f) });      // nghe thử khi chọn
  };
  document.querySelectorAll("#posPick button").forEach((b) => b.onclick = async () => { await save({ pos: b.dataset.pos }); render(); });
  document.querySelectorAll("#sizePick button").forEach((b) => b.onclick = async () => { await save({ size: b.dataset.size }); render(); });

  const bind = (id, key, lo, hi, def, restart) => {
    const el = $(id);
    el.addEventListener("change", async () => {
      const v = clamp(el.value, lo, hi, def);
      el.value = v;
      const patch = { [key]: v };
      if (id === "intervalMax" && v < cfg.interval) patch.interval = v;
      await save(patch, restart); render();
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
  };
  bind("interval", "interval", 1, 240, 60, true);
  bind("intervalMax", "interval_max", 1, 480, 120, true);
  bind("show", "show_secs", 3, 60, 5, false);
  document.querySelectorAll(".stepper button").forEach((b) => b.onclick = (e) => {
    const el = $(b.dataset.for), step = +b.dataset.step * (e.shiftKey ? 10 : 1);   // Shift = bước ×10 (Apple HIG)
    el.value = clamp((+el.value || 0) + step, +el.min, +el.max, +el.min);
    el.dispatchEvent(new Event("change"));
  });

  // friend
  $("room").addEventListener("change", async () => {
    const v = $("room").value.trim().toLowerCase();
    const ok = !v || ROOM_RE.test(v);
    $("room").classList.toggle("bad", !ok);
    $("room").title = ok ? "" : "8–48 ký tự: a-z, 0-9 và dấu -";
    if (!ok) return;
    $("room").value = v; await save({ room: v }); renderNet(); reconnect();
  });
  $("gen").onclick = async () => {
    const abc = "abcdefghjkmnpqrstuvwxyz23456789", r = crypto.getRandomValues(new Uint8Array(12));
    const code = "bubu-" + [...r].map((x) => abc[x % abc.length]).join("");
    $("room").value = code; $("room").classList.remove("bad");
    await save({ room: code }); renderNet(); reconnect();
  };
  $("copy").onclick = async () => {
    if (!cfg.room) return;
    try { await navigator.clipboard.writeText(cfg.room); } catch {}
    $("copy").textContent = "Đã chép"; setTimeout(() => ($("copy").textContent = "Sao chép"), 1000);
  };
  $("nick").addEventListener("change", () => save({ nick: $("nick").value.trim().slice(0, 20) }));
  $("server").addEventListener("change", async () => {
    await save({ server: $("server").value.trim().replace(/\/+$/, "") }); renderNet(); reconnect();
  });

  $("now").onclick = async () => {
    const b = $("now"); b.disabled = true; b.textContent = "Đã gửi!";
    await send({ cmd: "show" });
    setTimeout(() => { b.disabled = false; b.textContent = "Hiện ngay"; }, 1200);
  };

  $("simIn").onclick = async () => {
    const b = $("simIn"), note = $("simMsg"); b.disabled = true;
    const r = await send({ cmd: "simulate" });
    b.disabled = false;
    note.hidden = false; note.className = r?.ok ? "note" : "note err";
    note.textContent = r?.ok ? "Đã có tin mới từ Bạn. Xem ở mục Nhắn tin. Nếu đang mở một trang web, nhân vật sẽ hiện trên đó." : "Không mô phỏng được. Thử lại sau.";
  };

  // mở lại luôn giữ đúng mục lần trước (không tự nhảy sang mục khác); chỉ lần đầu chưa có mục nào được lưu
  // thì mở Kết nối nếu chưa thiết lập phòng, ngược lại mở Nhắc nhở. Tin mới chỉ hiện ở huy hiệu trên mục Nhắn tin.
  const last = localStorage.getItem("page");
  go(PAGES.includes(last) ? last : !(cfg.server && cfg.room) ? "conn" : "remind");
  markRead();
  document.addEventListener("visibilitychange", markRead);

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.chat) { chat = ch.chat.newValue || []; renderChat(); markRead(); }
    if (ch.state) { state = ch.state.newValue || {}; updateStatus(); $("run").checked = !!state.running; }
    if (ch.library) reloadCatalog();
    if (ch.unread) renderBadge(ch.unread.newValue || 0);
    if (ch.net) { net = ch.net.newValue || {}; renderNet(); }
    if (ch.config) {
      const old = cfg; cfg = { ...DEFAULTS, ...ch.config.newValue }; if (!cfg.server) cfg.server = DEFAULT_SERVER; render();
      if (old && (old.self !== cfg.self || old.call !== cfg.call)) reloadCatalog();   // lời nhắn mặc định đổi theo xưng hô
    }
  });
  setInterval(() => { if (document.visibilityState === "visible") updateStatus(); }, 1000);
}
init();

// icon nhân vật: đứng yên khi không rê chuột, chuyển thành GIF động khi rê chuột hoặc focus (tắt nếu người dùng bật giảm chuyển động)
const still = matchMedia("(prefers-reduced-motion: reduce)");
document.querySelectorAll("img.ic").forEach((img) => {
  const pic = img.getAttribute("src"), gif = pic.replace("/thumbs/", "/").replace(/\.png$/, ".gif");
  const play = () => { if (!still.matches) img.src = gif; };
  const stop = () => { img.src = pic; };
  const btn = img.closest("button");
  btn.addEventListener("pointerenter", play); btn.addEventListener("pointerleave", stop);
  btn.addEventListener("focus", play); btn.addEventListener("blur", stop);
});
