const DEFAULT_SERVER = "https://bubu-relay.love-bubu.workers.dev";
const DEFAULTS = { character: "Bubu", interval: 60, show_secs: 5, sound: true, language: null, random: false,
  interval_max: 120, sched_on: true, server: DEFAULT_SERVER, room: "", nick: "", dnd: false, fx: "up",
  pos: "br", size: "m", send_pos: "", send_size: "", send_sound: "", self: "anh", call: "bé" };
const ROOM_RE = /^[a-z0-9-]{8,48}$/;
const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m);
let cfg, cat, state = {}, net = {}, chat = [], picked = "", remindAt = 0;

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
    $("statusLabel").textContent = `${name} đang nghỉ (tự xuất hiện đang tắt)`;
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
  const pending = (m) => m.at > Date.now() && !m.cancelled;
  const sig = JSON.stringify(chat) + "|" + chat.filter(pending).length + "|" + !!(cfg.server && cfg.room);   // không đổi thì khỏi dựng lại (tránh giải mã lại hàng chục GIF)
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
    if (m.at) {
      const row = mk("div", { className: "msg-at" });
      row.append(mk("span", {}, m.cancelled ? `Đã hủy hẹn ${fmtAt(m.at)}` : pending(m) ? `Hẹn ${fmtAt(m.at)}` : `Đã đến giờ hẹn ${fmtAt(m.at)}`));
      if (pending(m)) {
        const b = mk("button", { type: "button", className: "btn" }, "Hủy hẹn");
        b.setAttribute("aria-label", `Hủy hẹn ${fmtAt(m.at)}`);
        b.onclick = async () => {
          b.disabled = true;
          const r = await send({ cmd: "remind-cancel", rid: m.rid });
          if (!r?.ok) { b.disabled = false; sendError("Chưa hủy được vì đang mất kết nối. Hãy thử lại khi có mạng."); }
        };
        row.append(b);
      }
      d.append(row);
    }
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
  $("msgText").disabled = !ready; $("gifBtn").disabled = !ready; $("atBtn").disabled = !ready;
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
function sendError(text) { const n = $("sendMsg"); n.hidden = false; n.className = "note err"; n.textContent = text; }

/* ---------- hẹn giờ nhắc ---------- */
const pad2 = (n) => String(n).padStart(2, "0");
const dayStart = (off) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + off); };
function dayName(d) {
  const t = d.toDateString();
  if (t === dayStart(0).toDateString()) return "hôm nay";
  if (t === dayStart(1).toDateString()) return "ngày mai";
  return `${["CN", "T2", "T3", "T4", "T5", "T6", "T7"][d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}
const fmtAt = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())} ${dayName(d)}`; };
let atTime = "";
function renderAt() {
  $("atChip").hidden = !remindAt;
  if (remindAt) $("atChipText").textContent = `Nhắc lúc ${fmtAt(remindAt)}`;
}
function atNote(text, err) { $("atNote").textContent = text; $("atNote").className = err ? "note err" : "note"; }
let atCheck = 0;       // khác 0: đang kiểm tra lại phiên bản máy chủ
const atOld = () => net.status === "on" && !(net.v >= 2);      // đã kết nối nhưng máy chủ còn bản cũ
function syncAt() {
  if (net.v >= 2) { clearTimeout(atCheck); atCheck = 0; }
  const old = !atCheck && atOld();
  atNote(atCheck ? "Đang kiểm tra máy chủ…" : old ? "Máy chủ chưa hỗ trợ hẹn giờ. Hãy cập nhật relay-server rồi mở lại bảng này." : "Đến đúng giờ này, tin và Bubu mới hiện trên máy bạn bè.", old);
  $("atOk").disabled = !!atCheck || old;
}
function openAt() {
  const pop = $("atPop"), btn = $("atBtn");
  if (!pop.hidden) return closeAt(true);
  window.scenePicker?.close(false); closeOpts(false);
  clearTimeout(atCheck); atCheck = 0;
  if (atOld()) {       // có thể máy chủ vừa được cập nhật sau khi kết nối: nối lại một lần để hỏi lại phiên bản
    atCheck = setTimeout(() => { atCheck = 0; syncAt(); }, 6000);
    send({ cmd: "net-reconnect" });
  }
  syncAt();
  const d = new Date(remindAt || Math.ceil((Date.now() + 30 * 60000) / 300000) * 300000);   // mặc định: khoảng 30 phút nữa
  $("atDay").replaceChildren(...Array.from({ length: 7 }, (_, i) => { const n = dayName(dayStart(i)); return mk("option", { value: i }, n[0].toUpperCase() + n.slice(1)); }));
  $("atDay").value = Math.max(0, Array.from({ length: 7 }, (_, i) => dayStart(i).toDateString()).indexOf(d.toDateString()));
  atTime = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  $("atTime").replaceChildren(window.timeField(atTime, (v) => { atTime = v; }));
  pop.hidden = false;
  const r = btn.getBoundingClientRect(), h = pop.offsetHeight;
  pop.style.left = Math.max(12, Math.min(r.left, innerWidth - pop.offsetWidth - 12)) + "px";
  if (r.top - 6 - h >= 12) { pop.style.top = ""; pop.style.bottom = innerHeight - r.top + 6 + "px"; }
  else { pop.style.bottom = ""; pop.style.top = Math.min(r.bottom + 6, Math.max(12, innerHeight - h - 12)) + "px"; }
  btn.setAttribute("aria-expanded", "true");
  $("atDay").focus({ preventScroll: true });
  document.addEventListener("pointerdown", atOutside, true);
  addEventListener("resize", atAway);
}
function closeAt(restore) {
  if ($("atPop").hidden) return;
  $("atPop").hidden = true; $("atBtn").setAttribute("aria-expanded", "false");
  document.removeEventListener("pointerdown", atOutside, true);
  removeEventListener("resize", atAway);
  if (restore) $("atBtn").focus();
}
// bảng chọn giờ (.tp) nằm ngoài popover này trong DOM nhưng vẫn là một phần của nó
const atOutside = (e) => { if (!$("atPop").contains(e.target) && !$("atBtn").contains(e.target) && !e.target.closest?.(".tp")) closeAt(false); };
const atAway = () => closeAt(false);
function confirmAt() {
  const [h, m] = atTime.split(":").map(Number), d = dayStart(+$("atDay").value);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= Date.now()) return atNote("Giờ này đã qua. Hãy chọn giờ muộn hơn.", true);
  remindAt = d.getTime();
  renderAt(); closeAt(false); focusInput();
}

// bảng "Cách hiện trên máy bạn bè": popover nhỏ gắn với nút ở thanh soạn tin
function toggleOpts() {
  const pop = $("optsPop"), btn = $("optBtn");
  if (!pop.hidden) return closeOpts(true);
  closeAt(false);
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
    if (p.err) {
      console.warn("update:", p.err);
      const net = /error sending request|timed out|dns|connect/i.test(String(p.err));
      return idle(net ? "Không kết nối được máy chủ cập nhật. Hãy kiểm tra mạng rồi thử lại." : "Chưa cập nhật được, hãy thử lại.");
    }
    if (p.installing) return show("installing", "Đang cài, BuDu sẽ tự mở lại…", "Đang cài…", true, null);
    const pct = p.total ? Math.min(100, Math.round((p.got / p.total) * 100)) : null;
    const mb = (p.got / 1048576).toFixed(1).replace(".", ",");   // chưa biết dung lượng tổng -> hiện số MB đã tải
    show("downloading", pct === null ? (p.got ? `Đang tải… ${mb} MB` : "Đang tải…") : `Đang tải ${pct}%`, pct === null ? "Đang tải…" : `${pct}%`, true, pct);
  });
  // chỉ lần khởi động đầu của tiến trình: Rust trả skipped nếu đã kiểm tra rồi (ẩn/hiện cửa sổ không kiểm tra lại)
  (async () => {
    const r = await send({ cmd: "update-startup" });
    if (r?.cur) { cur = r.cur; $("updVer").textContent = cur; }
    if (r?.skipped) return idle("");
    if (!r?.ok) { if (r) console.warn("update:", r.err); return idle(""); }
    if (!r.available) return idle("Bạn đang dùng bản mới nhất.");
    show("ready", `Có bản mới ${r.version}`, "Cập nhật ngay");
    const dlg = $("updDlg");
    $("updDlgD").textContent = `BuDu ${r.version} đã sẵn sàng. Bạn có muốn cập nhật ngay không?`;
    const ul = $("updNotes"); ul.textContent = "";
    const items = String(r.notes || "").split(/\r?\n/).map((l) => l.replace(/^\s*([-*•]\s+)?/, "").trim()).filter((l) => l && !l.startsWith("#"));
    items.slice(0, 12).forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
    ul.hidden = !items.length;
    dlg.addEventListener("close", () => { if (dlg.returnValue === "ok") btn.click(); }, { once: true });
    dlg.showModal(); dlg.focus();
  })();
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
  if (remindAt && remindAt <= Date.now()) return sendError("Giờ hẹn đã qua. Hãy chọn lại giờ.");
  const r = await send({ cmd: "send", scene: picked, text, fx: cfg.fx, pos: cfg.send_pos, sz: cfg.send_size, snd: cfg.send_sound || "", ...(remindAt ? { at: remindAt } : {}) });
  if (r?.ok) {
    $("msgText").value = ""; picked = ""; remindAt = 0; note.hidden = true; renderAt(); renderStrip(); updateCount();
  } else {
    sendError(r?.err === "server" ? "Máy chủ chưa hỗ trợ hẹn giờ. Hãy cập nhật relay-server rồi thử lại."
      : r?.err === "time" ? "Giờ hẹn đã qua. Hãy chọn lại giờ." : "Chưa kết nối — kiểm tra máy chủ và mã phòng.");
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
    closeOpts(false); closeAt(false);
    window.scenePicker.open(b, picked, (o) => { picked = o.id; renderStrip(); focusInput(); }, { random: false });
  };
  $("attachX").onclick = () => { picked = ""; renderStrip(); focusInput(); };
  $("optBtn").onclick = toggleOpts;
  $("atBtn").onclick = openAt;
  $("atOk").onclick = confirmAt;
  $("atX").onclick = () => { remindAt = 0; renderAt(); focusInput(); };
  $("atPop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeAt(true); } });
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
    else { closeOpts(false); closeAt(false); window.scenePicker?.close(false); }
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
  // thì mở Kết nối nếu chưa thiết lập phòng, ngược lại mở Hiển thị. Tin mới chỉ hiện ở huy hiệu trên mục Nhắn tin.
  const last = localStorage.getItem("page");
  go(PAGES.includes(last) ? last : !(cfg.server && cfg.room) ? "conn" : "remind");
  markRead();
  document.addEventListener("visibilitychange", markRead);

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.chat) { chat = ch.chat.newValue || []; renderChat(); markRead(); }
    if (ch.state) { state = ch.state.newValue || {}; updateStatus(); $("run").checked = !!state.running; }
    if (ch.library) reloadCatalog();
    if (ch.unread) renderBadge(ch.unread.newValue || 0);
    if (ch.net) { net = ch.net.newValue || {}; renderNet(); if (!$("atPop").hidden && (atCheck || $("atOk").disabled)) syncAt(); }
    if (ch.config) {
      const old = cfg; cfg = { ...DEFAULTS, ...ch.config.newValue }; if (!cfg.server) cfg.server = DEFAULT_SERVER; render();
      if (old && (old.self !== cfg.self || old.call !== cfg.call)) reloadCatalog();   // lời nhắn mặc định đổi theo xưng hô
    }
  });
  setInterval(() => { if (document.visibilityState === "visible") { updateStatus(); renderChat(); } }, 1000);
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
