// Chỉ chạy trong app desktop (Tauri): nối các API chrome.* mà giao diện cần sang phần Rust.
// Dữ liệu, hẹn giờ, tray và overlay đều do Rust giữ, nên không có WebView nào chạy nền.
// Trong extension Chrome thật (có chrome.runtime.id) hoặc trình duyệt thường (không có __TAURI__) file này không làm gì.
(() => {
  const T = window.__TAURI__;
  if (!T || window.chrome?.runtime?.id) return;
  document.documentElement.dataset.shell = "desktop";   // app có thanh tiêu đề hệ thống riêng
  const invoke = T.core.invoke;
  const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); }, fns }; };

  const changed = ev();
  T.event.listen("store-changed", (e) => changed.fns.slice().forEach((f) => f(e.payload, "local")));

  const storage = {
    async get(keys) {
      if (keys == null) return invoke("store_get", { keys: null });
      if (typeof keys === "string") return invoke("store_get", { keys: [keys] });
      if (Array.isArray(keys)) return invoke("store_get", { keys });
      const got = await invoke("store_get", { keys: Object.keys(keys) });   // object = giá trị mặc định
      return { ...keys, ...got };
    },
    async set(items) { await invoke("store_set", { items }); },
  };

  window.chrome = {
    storage: { local: storage, onChanged: changed },
    runtime: {
      getURL: (p) => new URL(p, location.href).href,
      sendMessage: (msg, cb) => invoke("bg_message", { msg }).then((r) => { cb && cb(r); return r; }),
      onMessage: ev(),
    },
  };
})();
