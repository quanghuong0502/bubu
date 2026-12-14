// Thư viện GIF + lời nhắn + lịch nhắc — dùng chung cho background (importScripts) và trang giao diện (<script>).
// GIF cố định trong thư mục characters/<tên>/ (build_characters.py sinh characters.json).
// Chỉnh sửa của người dùng được lưu riêng và gộp lên trên bộ mặc định:
//   chrome.storage.local "library" = { scenes: { id: { hidden, label, texts[] } }, schedule: {...}|null }
const LIB = (() => {
  const MAX_TEXT = 140;
  const GRACE_MIN = 20;                          // trễ quá số phút này thì bỏ qua mốc lịch
  const FALLBACK_MESSAGES = [
    "Uống miếng nước đi nè {gọi} ơi 💧", "Nghỉ xíu thôi nha, mắt {gọi} mỏi rồi đó 👀", "Đứng dậy vươn vai cái nào, rắc rắc rắc~",
    "Nhìn xa 20 giây cho mắt được thở nha 🌿", "Cứ từ từ thôi, {gọi} đang làm tốt lắm luôn á! ✨", "Ngồi thẳng lưng lên nào 🙈",
  ];
  const DEFAULT_SCHEDULE = {
    days: [1, 2, 3, 4, 5],                       // 0 = Chủ nhật … 6 = thứ Bảy
    slots: [
      { id: "morning", on: true, at: "10:00", scene: "happy", text: "Chào buổi sáng nè bé iu ☀️ Hôm nay mình cùng cố gắng nha!" },
      { id: "lunch",   on: true, at: "11:50", scene: "eat",   text: "Sắp đến giờ ăn trưa rồi nè 🍚 Bé lưu việc đang làm lại, chuẩn bị đi ăn thôi!" },
      { id: "noon",    on: true, at: "13:30", scene: "duck",  text: "Chào buổi chiều nè 🌤️ Bé ăn no rồi thì mình làm việc tiếp thôi, cố lên nha!" },
      { id: "leave",   on: true, at: "17:50", scene: "hug",   text: "Sắp tan làm rồi nè ⏰ Bé nhớ chấm công trước khi về nha! Đi đường cẩn thận, về đến nhà bình an nhé 🏠💖" },
    ],
  };

  // Xưng hô: lời nhắn mặc định viết với {xưng} (mình) và {gọi} (người nhận); {Xưng}/{Gọi} viết hoa đầu câu
  const SELF = ["anh", "em", "bé"], CALL = ["anh", "em", "bé"];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  async function pronouns() {
    const { config } = await chrome.storage.local.get("config");
    const c = config || {};
    return { self: SELF.includes(c.self) ? c.self : "anh", call: CALL.includes(c.call) ? c.call : "bé" };
  }
  const pron = (t, p) => String(t).replace(/\{(xưng|Xưng|gọi|Gọi)\}/g, (_, k) => {
    const v = k.toLowerCase() === "xưng" ? p.self : p.call;
    return k[0] === k[0].toUpperCase() ? cap(v) : v;
  });

  const stem = (f) => f.replace(/\.[^.]+$/, "");
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const cleanLines = (arr) => (Array.isArray(arr) ? arr : [])
    .map((s) => String(s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TEXT)).filter(Boolean);

  // ---------- dữ liệu ----------
  let _chars;
  async function builtins() {
    if (!_chars) _chars = await (await fetch(chrome.runtime.getURL("characters.json"))).json();
    return _chars;
  }
  // Danh sách âm thanh dùng chung: audio/sounds.json do build_characters.py sinh từ thư mục audio/
  let _sounds;
  async function soundList() {
    if (!_sounds) {
      try {
        const r = await (await fetch(chrome.runtime.getURL("audio/sounds.json"), { cache: "no-store" })).json();
        _sounds = (Array.isArray(r) ? r : []).filter((x) => x && typeof x.file === "string" && x.file && !/[\\/]/.test(x.file))
          .map((x) => ({ file: x.file, label: String(x.label || x.file) }));
      } catch (e) { _sounds = []; }
    }
    return _sounds;
  }
  const soundPath = (file) => `audio/${encodeURIComponent(file)}`;
  async function getMeta() {
    const { library } = await chrome.storage.local.get("library");
    return { scenes: {}, schedule: null, ...(library || {}) };
  }
  async function setMeta(fn) {
    const meta = await getMeta();
    const next = (await fn(meta)) || meta;
    await chrome.storage.local.set({ library: next });
    return next;
  }

  // Danh mục đã gộp: bộ mặc định + chỉnh sửa của người dùng
  async function catalog() {
    const chars = await builtins();
    const name = Object.keys(chars).sort()[0];
    const ch = chars[name] || { langs: [], scenes: [], messages: {} };
    const lang = ch.langs.includes("vi") ? "vi" : ch.langs[0] || "";
    const meta = await getMeta();
    const pr = await pronouns();
    const sounds = await soundList();
    const ov = meta.scenes || {};
    const scenes = [];
    for (const sc of ch.scenes) {
      const id = stem(sc.image).toLowerCase(), o = ov[id] || {};
      const soundFile = o.sound && sounds.some((x) => x.file === o.sound) ? o.sound : "";   // âm thanh riêng của GIF này ("" = mặc định)
      const defLabel = ((ch.labels || {})[lang] || {})[id] || id;
      const def = [(lang && sc.texts[lang]) || sc.texts[""]].filter(Boolean).map((t) => pron(t, pr));
      scenes.push({
        id, label: o.label || defLabel, defLabel, hidden: !!o.hidden,
        texts: o.texts || def, defTexts: def, edited: !!(o.texts || o.label || o.sound),
        url: chrome.runtime.getURL(`characters/${name}/${sc.image}`),
        thumb: chrome.runtime.getURL(`characters/${name}/${sc.thumb || sc.image}`),   // ảnh tĩnh nhỏ cho lưới; thiếu thì dùng GIF
        soundFile,
        sound: soundFile ? soundPath(soundFile) : sc.sound ? `characters/${name}/${sc.sound}` : null,   // null -> dùng defaultSound
      });
    }
    const defMessages = ((lang && ch.messages[lang]) || ch.messages[""] || FALLBACK_MESSAGES).map((t) => pron(t, pr));
    return {
      character: name, scenes, sounds, messages: defMessages, schedule: meta.schedule || clone(DEFAULT_SCHEDULE),
      scheduleEdited: !!meta.schedule, defaultSound: ch.defaultSound ? `characters/${name}/${ch.defaultSound}` : null,
    };
  }

  // Lời nhắn cho một cảnh: ngẫu nhiên trong các câu riêng, không có thì lấy câu chung
  function pickText(cat, scene) {
    const pool = scene && scene.texts.length ? scene.texts : cat.messages;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : "";
  }

  // ---------- chỉnh sửa ----------
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  // Nội dung trùng với mặc định thì không lưu (để nút "Khôi phục mặc định" chỉ hiện khi thật sự đã sửa)
  const setScene = async (id, patch) => {
    const sc = (await catalog()).scenes.find((x) => x.id === id);
    return setMeta((m) => {
    const cur = { ...(m.scenes[id] || {}), ...patch };
    if ("texts" in patch) {
      const t = patch.texts == null ? null : cleanLines(patch.texts);
      cur.texts = !t || (sc && same(t, sc.defTexts)) ? undefined : t;
    }
    if ("label" in patch) {
      const l = patch.label ? String(patch.label).trim().slice(0, 32) : "";
      cur.label = !l || l === (sc ? sc.defLabel : id) ? undefined : l;
    }
    if ("sound" in patch) cur.sound = patch.sound ? String(patch.sound).slice(0, 120) : undefined;
    Object.keys(cur).forEach((k) => cur[k] === undefined && delete cur[k]);
    if (Object.keys(cur).length) m.scenes[id] = cur; else delete m.scenes[id];
    });
  };
  const resetScene = (id) => setMeta((m) => { delete m.scenes[id]; });
  const setSchedule = (s) => setMeta((m) => {
    const c = s == null ? null : cleanSchedule(s);
    m.schedule = !c || JSON.stringify(c) === JSON.stringify(cleanSchedule(DEFAULT_SCHEDULE)) ? null : c;
  });

  function cleanSchedule(s) {
    const days = [...new Set((s.days || []).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
    const slots = (s.slots || []).slice(0, 24).map((x, i) => ({
      id: /^[a-z0-9-]{1,24}$/i.test(x.id) ? x.id : "s" + Date.now().toString(36) + i,
      on: x.on !== false,
      at: /^([01]\d|2[0-3]):[0-5]\d$/.test(x.at) ? x.at : "09:00",
      scene: typeof x.scene === "string" ? x.scene.slice(0, 32) : "",
      text: cleanLines([x.text])[0] || "",
    }));
    return { days, slots };
  }

  // Phát âm thanh của một GIF (hoặc âm mặc định) ngay trong trang hiện tại
  let _audio;
  function play(cat, scene) {
    const rel = (scene && scene.sound) || cat.defaultSound;
    if (!rel) return;
    try { _audio && _audio.pause(); _audio = new Audio(chrome.runtime.getURL(rel)); _audio.play().catch(() => {}); } catch (e) { /* bỏ qua */ }
  }

  return { play, soundPath, SELF, CALL, MAX_TEXT, GRACE_MIN, DEFAULT_SCHEDULE, stem, catalog, pickText, setScene, resetScene, setSchedule };
})();
