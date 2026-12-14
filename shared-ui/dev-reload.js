// Chỉ dùng khi phát triển: tự reload extension khi file mã nguồn thay đổi.
// Chỉ chạy với bản "Load unpacked" (installType === "development"); bản cài từ store bỏ qua.
(() => {
  const FILES = [
    "manifest.json", "background.js", "dev-reload.js", "content.js", "library.js", "manage.js",
    "desktop-shim.js", "overlay.html", "popup.html", "popup.css", "popup.js", "offscreen.html", "offscreen.js", "characters.json", "audio/sounds.json",
  ];
  const UI = "popup.html";
  let last = null, busy = false;

  async function snapshot() {
    const parts = await Promise.all(FILES.map((f) =>
      fetch(chrome.runtime.getURL(f), { cache: "no-store" }).then((r) => (r.ok ? r.text() : "")).catch(() => "")
    ));
    return parts.join("\u0000");
  }

  async function check() {
    if (busy) return;
    busy = true;
    try {
      const now = await snapshot();
      if (last !== null && now !== last) {
        // ghi nhớ tab cài đặt đang mở để mở lại sau khi reload
        const open = await chrome.tabs.query({ url: chrome.runtime.getURL(UI) });
        await chrome.storage.local.set({ devReopenUI: open.length > 0 });
        console.log("[dev-reload] phát hiện thay đổi, đang reload…");
        chrome.runtime.reload();
        return;
      }
      last = now;
    } finally { busy = false; }
  }

  chrome.management.getSelf(async (self) => {
    if (self.installType !== "development") return;
    const { devReopenUI } = await chrome.storage.local.get("devReopenUI");
    if (devReopenUI) {
      await chrome.storage.local.remove("devReopenUI");
      const open = await chrome.tabs.query({ url: chrome.runtime.getURL(UI) });
      if (!open.length) chrome.tabs.create({ url: chrome.runtime.getURL(UI), active: false });
    }
    check();
    setInterval(check, 1000);                                   // khi service worker đang thức
    chrome.alarms.create("dev-reload", { periodInMinutes: 0.5 }); // đánh thức worker định kỳ
    chrome.alarms.onAlarm.addListener((a) => { if (a.name === "dev-reload") check(); });
  });
})();
