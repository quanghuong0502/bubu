let current = null; // čuvamo referencu da zvuk ne prekine
chrome.runtime.onMessage.addListener((m) => {
  if (m.type !== "kublach-play") return;
  if (current) current.pause();   // âm mới thay âm cũ, mỗi âm phát một lần
  current = new Audio(m.url);
  current.play().catch((e) => console.warn("Sound error:", e));
});
