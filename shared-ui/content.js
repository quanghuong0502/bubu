// chẩn đoán (app desktop): lỗi JS trong overlay được ghi vào bubu.log
if (window.__TAURI__ && window.chrome?.runtime) {
  const logErr = (t) => { try { chrome.runtime.sendMessage({ cmd: "overlay-log", text: String(t).slice(0, 300) }); } catch (e) {} };
  addEventListener("error", (e) => logErr("error " + e.message + " @" + e.lineno));
  addEventListener("unhandledrejection", (e) => logErr("reject " + (e.reason && e.reason.message || e.reason)));
  logErr("content loaded");
}
// Nhân vật + bong bóng thoại trên trang web.
// Thứ tự: tải ảnh xong → nhân vật vào (chuyển động lò xo, bẹp khi tiếp đất) → bong bóng bung ra từ đuôi → chữ hiện từng từ.
// Thanh thời gian ở đáy bong bóng; rê chuột để tạm dừng. Bấm nhân vật, nút × hoặc Esc để đóng.
// prefers-reduced-motion: chỉ hiện/ẩn mờ dần.
{
  // Bản cũ còn sót trong tab (sau khi cập nhật extension) → gỡ trước khi nạp bản mới
  try { if (window.__kublachHandler) chrome.runtime.onMessage.removeListener(window.__kublachHandler); } catch (e) {}
  try { window.__kublachClose?.(true); } catch (e) {}
  try { if (window.__kublachHost) window.__kublachHost.remove(); } catch (e) {}

  const SIZE = { s: { img: 140, k: 0.92 }, m: { img: 200, k: 1 }, l: { img: 320, k: 1.15 }, xl: { img: 460, k: 1.3 } };
  const PLACE = {
    br: "right:24px;bottom:24px", bl: "left:24px;bottom:24px",
    tr: "right:24px;top:24px", tl: "left:24px;top:24px",
    c: "left:50%;top:50%;transform:translate(-50%,-50%)",
  };
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Đường cong lò xo → CSS linear() (giống SwiftUI / Fluent spring)
  const springCache = new Map();
  function spring(stiffness = 180, damping = 16) {
    const key = stiffness + ":" + damping;
    if (springCache.has(key)) return springCache.get(key);
    let x = 0, v = 0, t = 0;
    const dt = 1 / 120, pts = [];
    while (t < 3) {
      v += (stiffness * (1 - x) - damping * v) * dt;
      x += v * dt; t += dt;
      pts.push(x);
      if (Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.01) break;
    }
    const step = Math.max(1, Math.floor(pts.length / 60));
    const out = [0];
    for (let i = step; i < pts.length; i += step) out.push(+pts[i].toFixed(4));
    out.push(1);
    const r = { easing: `linear(${out.join(",")})`, duration: Math.round(t * 1000) };
    springCache.set(key, r);
    return r;
  }
  const EASE_OUT = "cubic-bezier(0,0,0,1)", EASE_IN = "cubic-bezier(.5,0,.75,0)";

  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box}
    .stage{--ink:#2f2622;--muted:#6f625a;--bg:#fff;--line:rgba(60,40,30,.16);--line-strong:rgba(60,40,30,.30);--accent:#c4486a;--accent-ink:#fff;--soft:rgba(196,72,106,.12);
      display:flex;flex-direction:column;align-items:center;gap:2px;font:calc(14px * var(--k))/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;
      color:var(--ink);-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none;cursor:default}
    .stage.top{flex-direction:column-reverse}
    @media (prefers-color-scheme:dark){.stage{--ink:#f3ebe4;--muted:#a8998e;--bg:#2c2726;--line:rgba(255,240,230,.14);--line-strong:rgba(255,240,230,.30);--accent:#f08aa3;--accent-ink:#1f1b1a;--soft:rgba(240,138,163,.16)}}

    .bubble{position:relative;min-width:132px;max-width:calc(300px * var(--k));padding:12px 16px 14px;border-radius:14px;background:var(--bg);
      border:1px solid var(--line);box-shadow:0 8px 24px rgba(40,25,15,.14),0 1px 3px rgba(40,25,15,.10);opacity:0;transform-origin:50% 100%}
    .top .bubble{transform-origin:50% 0}
    .bubble::after{content:"";position:absolute;left:50%;bottom:-7px;width:12px;height:12px;margin-left:-6px;background:var(--bg);
      border-right:1px solid var(--line);border-bottom:1px solid var(--line);transform:rotate(45deg);border-bottom-right-radius:3px}
    .top .bubble::after{bottom:auto;top:-7px;transform:rotate(-135deg)}
    .more{display:block;margin-top:6px;font-size:.78em;font-weight:600;color:var(--accent)}
    .more[hidden]{display:none}
    .from{display:block;margin-bottom:2px;font-size:.86em;font-weight:600;color:var(--accent)}
    .msg{margin:0 0 2px;font-size:1.3em;font-weight:600;line-height:1.35;letter-spacing:-.005em;word-wrap:break-word;overflow-wrap:anywhere}
    .msg .w{display:inline-block;white-space:pre}
    .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
    .done{display:block;width:100%;min-height:30px;margin-top:8px;padding:4px 12px;border:1px solid transparent;border-radius:15px;background:var(--accent);color:var(--accent-ink);font:inherit;font-size:.9em;font-weight:600;cursor:default}
    .done:hover{filter:brightness(.95)}
    .done:disabled{background:var(--soft);color:var(--ink)}
    .quick{display:flex;align-items:center;gap:10px;margin-top:8px}
    .quick input{flex:1;min-width:0;height:30px;padding:0 12px;border:1px solid var(--line-strong,var(--line));border-radius:15px;background:var(--bg);color:var(--ink);font:inherit;font-size:.9em;user-select:text;-webkit-user-select:text;cursor:text}
    .quick input::placeholder{color:var(--muted)}
    .quick input:focus{outline:none;border-color:var(--accent);background:var(--bg)}
    .quick .go{width:30px;height:30px;flex:none;display:grid;place-items:center;border:0;border-radius:50%;background:var(--accent);color:var(--accent-ink);padding:0;cursor:default}
    .quick .go:disabled{background:var(--soft);color:var(--muted)}
    .quick .go:has(img),.quick .go:has(img):disabled{background:transparent}
    .quick .go:disabled img{opacity:.6}
    .quick .go svg{width:14px;height:14px;fill:currentColor}
    .quick.sent input{opacity:.6}
    .quick .gifbtn{width:30px;height:30px;flex:none;display:grid;place-items:center;border:0;border-radius:50%;background:transparent;color:var(--muted);padding:0;cursor:default}
    .quick .gifbtn:hover,.quick .gifbtn[aria-expanded=true]{background:transparent;color:var(--ink)}
    .quick .gifbtn:has(img):hover,.quick .gifbtn:has(img)[aria-expanded=true]{background:transparent}
    .quick .gifbtn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.4}
    .quick .go img,.quick .gifbtn img{width:100%;height:100%;object-fit:cover;border-radius:50%}
    .quick .go{width:38px;height:38px}
    .quick .gifbtn{width:38px;height:38px}
    .gifs{display:grid;grid-template-rows:repeat(2,44px);grid-auto-flow:column;grid-auto-columns:44px;gap:6px;margin-top:8px;padding:2px 2px 6px;max-width:100%;overflow-x:auto;scrollbar-width:thin}
    .gifs[hidden]{display:none}
    .gifs button{flex:none;width:44px;height:44px;min-width:0;padding:0;border:0;border-radius:8px;overflow:hidden;background:transparent;cursor:default}
    .gifs button:disabled{opacity:.5}
    .gifs img{display:block;width:100%;height:100%;object-fit:cover}
    .gifs button:focus-visible,.quick .gifbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .close{position:absolute;top:-8px;right:-8px;width:22px;height:22px;display:grid;place-items:center;border:1px solid var(--line);border-radius:50%;
      background:var(--bg);color:var(--muted);padding:0;cursor:default;opacity:0;transform:scale(.8);transition:opacity 83ms linear,transform 167ms ${EASE_OUT}}
    .close svg{width:10px;height:10px;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;fill:none}
    .stage:hover .close,.close:focus-visible{opacity:1;transform:none}
    .close:hover{color:var(--ink)}
    button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .timer{position:absolute;left:12px;right:12px;bottom:4px;height:2px;border-radius:1px;background:var(--line);overflow:hidden}
    .timer i{display:block;height:100%;background:var(--accent);opacity:.7;transform-origin:0 50%}

    .char{position:relative;display:flex;justify-content:center;opacity:0}
    .body{transform-origin:50% 100%}
    .top .body{transform-origin:50% 0}
    .lift{transition:transform 167ms ${EASE_OUT}}
    .char:hover .lift{transform:translateY(-3px)}
    img{display:block;width:auto;height:auto;max-width:var(--img);max-height:var(--img);-webkit-user-drag:none;pointer-events:none}
    .shadow{position:absolute;left:50%;bottom:-4px;width:58%;height:10px;margin-left:-29%;border-radius:50%;
      background:radial-gradient(closest-side,rgba(40,25,15,.22),transparent);transform-origin:50% 50%}
    .top .shadow,.center .shadow{display:none}
    .miss{padding:8px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);color:var(--muted);font-size:.86em}

    @media (forced-colors:active){
      .bubble,.bubble::after,.close,.miss{border-color:CanvasText}
      .gifs button,.quick .gifbtn{border:1px solid CanvasText}
      .timer i{background:Highlight;forced-color-adjust:none}
      .shadow{display:none}
    }`;

  let current = null;      // { host, close }

  function words(el, text) {
    const sr = Object.assign(document.createElement("span"), { className: "sr", textContent: text });
    const vis = document.createElement("span");
    vis.setAttribute("aria-hidden", "true");
    const parts = text.split(/(\s+)/).filter(Boolean);
    for (const p of parts) {
      const s = document.createElement("span");
      s.className = /^\s+$/.test(p) ? "" : "w";
      s.textContent = p;
      vis.append(s);
    }
    el.append(sr, vis);
    return [...vis.querySelectorAll(".w")];
  }

  // icon đứng yên (PNG), rê chuột hoặc focus thì chạy GIF cùng tên
  function animateIcon(btn, img) {
    const still = img.getAttribute("src") || "", gif = still.replace(/\.png$/, ".gif");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const play = () => { if (!reduce.matches && gif !== still) img.src = gif; };
    const stop = () => { img.src = still; };
    btn.addEventListener("pointerenter", play); btn.addEventListener("pointerleave", stop);
    btn.addEventListener("focus", play); btn.addEventListener("blur", stop);
  }

  // App desktop: cửa sổ overlay tự phát âm khi gửi (extension thì background phát). Không có đường dẫn = đang tắt âm thanh.
  async function show({ character, message, image, seconds, from, reply, remind, fx, pos, sz, scenes, gifIcon, sendIcon, sendSound }) {
    current?.close(true);
    const place = PLACE[pos] ? pos : "br";
    const top = place === "tr" || place === "tl", left = place === "bl" || place === "tl", center = place === "c";
    const size = SIZE[sz] || SIZE.m;
    const kind = ["up", "run", "bounce", "wiggle"].includes(fx) ? fx : "up";
    const still = reduced();

    // tải và giải mã ảnh trước để nhân vật không hiện khung trống
    let img = null;
    if (image) {
      img = new Image();
      img.alt = "";
      img.draggable = false;
      img.src = image;
      await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 1200))]);
    }

    const host = document.createElement("div");
    host.style.cssText = `all:initial;position:fixed;${PLACE[place]};z-index:2147483647;`;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${CSS}</style>
      <div class="stage ${top ? "top" : ""} ${center ? "center" : ""}" style="--k:${size.k};--img:${size.img}px">
        <div class="bubble" role="status" aria-live="polite">
          <p class="msg"></p>
          <button class="close" type="button" aria-label="Đóng" title="Đóng (Esc)"><svg viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6"/></svg></button>
          <div class="timer"><i></i></div>
        </div>
        <div class="char"><div class="shadow"></div><div class="lift"><div class="body"></div></div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    const stage = $(".stage"), bubble = $(".bubble"), msg = $(".msg"), charEl = $(".char"), body = $(".body"), shadow = $(".shadow"), bar = $(".timer i");

    if (from) msg.before(Object.assign(document.createElement("span"), { className: "from", textContent: from }));
    const ws = words(msg, message || "");
    if (img) body.append(img);
    else body.append(Object.assign(document.createElement("div"), { className: "miss", textContent: `(thêm ảnh vào characters/${character}/)` }));

    let timerAnim = null, closed = false, hitTimer = null;
    let isBusy = () => false;                         // đang gõ dở trả lời: tin mới phải xếp hàng, không được thay thế
    const more = Object.assign(document.createElement("span"), { className: "more", hidden: true });
    bubble.append(more);
    if (reply && window.__TAURI__) hitTimer = setInterval(() => {
      const q = stage.getBoundingClientRect();
      chrome.runtime.sendMessage({ cmd: "overlay-hit", rect: { x: q.left, y: q.top, w: q.width, h: q.height }, busy: isBusy() }, (res) => {
        const n = (res && res.queued) | 0;
        more.hidden = !n; more.textContent = n ? `+${n} tin mới` : "";
      });
    }, 100);
    const anims = [];
    const run = (el, frames, opts) => { const a = el.animate(frames, { fill: "both", ...opts }); anims.push(a); return a; };

    // ---------- đóng ----------
    function close(immediate) {
      if (closed) return;
      closed = true;
      clearInterval(hitTimer);
      if (reply && window.__TAURI__) chrome.runtime.sendMessage({ cmd: "overlay-closed" });   // Rust hiện tin đang xếp hàng
      window.removeEventListener("keydown", onKey, true);
      if (current?.host === host) current = null;
      if (immediate === true) { host.remove(); return; }
      anims.forEach((a) => a.pause());
      if (still) {
        stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" }).finished.then(() => host.remove());
        return;
      }
      bubble.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.92)" }], { duration: 120, easing: EASE_IN, fill: "forwards" });
      const away = center ? "scale(.6)" : `translateY(${(top ? -1 : 1) * size.img * 1.2}px)`;
      charEl.animate([{ transform: "none", opacity: 1 }, { transform: away, opacity: 0 }],
        { duration: 260, delay: 60, easing: EASE_IN, fill: "forwards" }).finished.then(() => host.remove());
    }
    const onKey = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey, true);
    current = { host, close };
    window.__kublachClose = close;

    $(".close").addEventListener("click", (e) => { e.stopPropagation(); close(); });
    // kéo nhân vật + bong bóng quanh màn hình (trong app desktop kéo cả cửa sổ; trên trang web kéo khung hiện)
    let dragMoved = false, dragging = false;
    // đang kéo thì đồng hồ đếm ngược dừng; thả chuột thì chạy tiếp (trừ khi chuột vẫn đang ở trên nhân vật)
    const beginDrag = () => { dragging = true; timerAnim?.pause(); };
    const endDrag = () => { if (!dragging) return; dragging = false; if (!closed && !stage.matches(":hover")) timerAnim?.play(); };
    addEventListener("pointerup", endDrag);
    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button,input,textarea,select,a,form")) return;
      dragMoved = false;
      beginDrag();
      const r = host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      host.style.left = r.left + "px"; host.style.top = r.top + "px"; host.style.right = "auto"; host.style.bottom = "auto";
      const move = (ev) => {
        if (Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) > 4) dragMoved = true;
        // giữ khung trong màn hình: không kéo ra ngoài mép
        const maxX = Math.max(0, innerWidth - host.offsetWidth), maxY = Math.max(0, innerHeight - host.offsetHeight);
        host.style.left = Math.min(maxX, Math.max(0, ev.clientX - dx)) + "px";
        host.style.top = Math.min(maxY, Math.max(0, ev.clientY - dy)) + "px";
      };
      const up = () => { removeEventListener("pointermove", move); endDrag(); };
      addEventListener("pointermove", move); addEventListener("pointerup", up, { once: true });
    });
    charEl.addEventListener("click", () => { if (!dragMoved) close(); });

    // ---------- trả lời nhanh (tin từ bạn bè) ----------
    if (reply) {
      // ô nhập nhanh: gõ rồi Enter để gửi lời nhắn, không cần mở app
      const quick = document.createElement("form");
      quick.className = "quick";
      quick.innerHTML = `<input type="text" maxlength="140" placeholder="Trả lời…" autocomplete="off" aria-label="Trả lời nhanh"><button class="go" type="submit" title="Gửi (Enter)" aria-label="Gửi" disabled></button>`;
      const goImg = Object.assign(document.createElement("img"), { src: sendIcon || "", alt: "", className: "ic", draggable: false });
      quick.querySelector(".go").append(goImg);
      animateIcon(quick.querySelector(".go"), goImg);
      const input = quick.querySelector("input"), go = quick.querySelector(".go");
      input.addEventListener("input", () => { go.disabled = !input.value.trim(); });
      isBusy = () => !quick.classList.contains("sent") && (document.activeElement === input || !!input.value.trim());
      // phím gõ không được lọt ra trang web phía sau (phím tắt của trang)
      for (const t of ["keydown", "keyup", "keypress"]) input.addEventListener(t, (e) => { if (e.key !== "Escape") e.stopPropagation(); });
      quick.addEventListener("submit", (e) => {
        e.preventDefault(); e.stopPropagation();
        const text = input.value.trim();
        if (!text) return;
        input.disabled = go.disabled = true;
        chrome.runtime.sendMessage({ cmd: "send", scene: "", text, fx: "bounce" }, (res) => {
          const ok = !!(res && res.ok);
          if (ok) { input.value = "✓ Đã gửi"; quick.classList.add("sent"); timerAnim?.pause(); setTimeout(close, 900); }
          else { input.disabled = false; go.disabled = false; input.placeholder = "Chưa gửi được, thử lại"; }
        });
      });
      $(".timer").before(quick);

      // lời nhắc hẹn giờ: một nút để báo lại là đã làm xong
      if (remind) {
        const done = Object.assign(document.createElement("button"), { type: "button", className: "done", textContent: "Xong" });
        done.addEventListener("click", (e) => {
          e.stopPropagation();
          done.disabled = true;
          chrome.runtime.sendMessage({ cmd: "send", scene: "hug", text: `Xong rồi nè: ${message}`.slice(0, 140), fx: "bounce" }, (res) => {
            if (res && res.ok) { done.textContent = "✓ Đã báo lại"; timerAnim?.pause(); setTimeout(close, 900); }
            else { done.disabled = false; done.textContent = "Chưa gửi được, thử lại"; }
          });
        });
        quick.before(done);
      }

      // chọn GIF để gửi ngay (lưới ảnh thu gọn, bấm nút GIF để mở)
      if (scenes && scenes.length) {
        const input = quick.querySelector("input"), go = quick.querySelector(".go");
        const gifBtn = document.createElement("button");
        gifBtn.type = "button"; gifBtn.className = "gifbtn"; gifBtn.title = "Gửi ảnh GIF"; gifBtn.setAttribute("aria-label", "Gửi ảnh GIF");
        gifBtn.setAttribute("aria-expanded", "false");
        const gifImg = Object.assign(document.createElement("img"), { src: gifIcon || "", alt: "", className: "ic", draggable: false });
        gifBtn.append(gifImg);
        animateIcon(gifBtn, gifImg);
        const gifs = document.createElement("div");
        gifs.className = "gifs"; gifs.hidden = true; gifs.setAttribute("role", "group"); gifs.setAttribute("aria-label", "Ảnh GIF");
        for (const s of scenes) {
          const b = document.createElement("button");
          b.type = "button"; b.title = s.label; b.setAttribute("aria-label", s.label);
          b.append(Object.assign(document.createElement("img"), { src: s.thumb, alt: "", draggable: false }));
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            gifs.querySelectorAll("button").forEach((x) => { x.disabled = true; });
            input.disabled = go.disabled = true;
            chrome.runtime.sendMessage({ cmd: "send", scene: s.id, text: "", fx: "bounce" }, (res) => {
              const ok = !!(res && res.ok);
              if (ok) { input.value = "✓ Đã gửi"; quick.classList.add("sent"); timerAnim?.pause(); setTimeout(close, 900); }
              else { gifs.querySelectorAll("button").forEach((x) => { x.disabled = false; }); input.disabled = go.disabled = false; input.placeholder = "Chưa gửi được, thử lại"; }
            });
          });
          gifs.append(b);
        }
        gifBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          gifs.hidden = !gifs.hidden; gifBtn.setAttribute("aria-expanded", String(!gifs.hidden));
        });
        input.before(gifBtn);
        $(".timer").before(gifs);
      }
    }

    (document.body || document.documentElement).appendChild(host);
    window.__kublachHost = host;

    // ---------- chuyển động vào ----------
    let arrive = 0;                                   // ms: lúc nhân vật đã vào chỗ
    if (still) {
      run(charEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
      run(bubble, [{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
      arrive = 150;
    } else {
      const H = (size.img + 80) * (top ? -1 : 1);     // vào từ cạnh màn hình gần nhất
      const land = (delay) => {                       // bẹp khi tiếp đất rồi bật lại
        const sp = spring(320, 14);
        run(body, [{ transform: "scale(1.12,.86)" }, { transform: "none" }], { duration: sp.duration, easing: sp.easing, delay });
        run(shadow, [{ transform: "scaleX(1.25)", opacity: 1 }, { transform: "none", opacity: 1 }], { duration: sp.duration, easing: sp.easing, delay });
      };
      if (kind === "up") {
        const sp = spring(170, 17);
        run(charEl, [{ opacity: 0, transform: `translateY(${H}px)` }, { opacity: 1, offset: 0.15 }, { opacity: 1, transform: "none" }], { duration: sp.duration, easing: sp.easing });
        run(shadow, [{ opacity: 0, transform: "scale(.3)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: 120, easing: EASE_OUT });
        arrive = 300;
        land(arrive - 40);
      } else if (kind === "run") {
        const X = (Math.min(innerWidth, 900) * 0.6) * (left ? -1 : 1);
        const sp = spring(110, 19);
        run(charEl, [{ opacity: 0, transform: `translateX(${X}px)` }, { opacity: 1, offset: 0.1 }, { opacity: 1, transform: "none" }], { duration: sp.duration, easing: sp.easing });
        run(body, [{ transform: "none" }, { transform: `translateY(${top ? 8 : -10}px) rotate(${left ? 4 : -4}deg)` }, { transform: "none" }],
          { duration: 200, iterations: 3, easing: "ease-in-out" });
        arrive = 600;
        land(arrive);
      } else if (kind === "bounce") {
        const s = top ? -1 : 1;
        run(charEl, [
          { opacity: 0, transform: `translateY(${H}px)`, easing: EASE_OUT },
          { opacity: 1, transform: `translateY(${-46 * s}px)`, offset: 0.38, easing: "cubic-bezier(.4,0,1,1)" },
          { transform: "none", offset: 0.6, easing: EASE_OUT },
          { transform: `translateY(${-16 * s}px)`, offset: 0.76, easing: "cubic-bezier(.4,0,1,1)" },
          { transform: "none", offset: 0.9 },
          { opacity: 1, transform: "none" },
        ], { duration: 900 });
        run(shadow, [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 200 });
        arrive = 540;
        land(540); land(810);
      } else {                                        // wiggle: bật ra từ điểm neo rồi đung đưa nhẹ
        const sp = spring(260, 13);
        run(charEl, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, offset: 0.2 }, { opacity: 1, transform: "none" }], { duration: sp.duration, easing: sp.easing });
        run(shadow, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "none" }], { duration: sp.duration, easing: sp.easing });
        arrive = 220;
        run(body, [{ transform: "rotate(-4deg)" }, { transform: "rotate(4deg)" }],
          { duration: 800, delay: 500, iterations: 6, direction: "alternate", easing: "ease-in-out" });
      }
      // bong bóng bung ra từ đuôi, chữ hiện từng từ
      const bs = spring(300, 20);
      run(bubble, [{ opacity: 0, transform: "scale(.6) translateY(6px)" }, { opacity: 1, offset: 0.25 }, { opacity: 1, transform: "none" }],
        { duration: bs.duration, easing: bs.easing, delay: arrive });
      const gap = Math.min(40, 650 / Math.max(1, ws.length));
      ws.forEach((w, i) => run(w, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: arrive + 90 + i * gap, easing: EASE_OUT }));
    }

    // ---------- thời gian hiển thị: thanh đếm ngược, rê chuột để dừng ----------
    timerAnim = bar.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }],
      { duration: Math.max(3, seconds || 8) * 1000, delay: arrive, easing: "linear", fill: "both" });
    timerAnim.finished.then(() => close()).catch(() => {});
    stage.addEventListener("pointerenter", () => timerAnim.pause());
    stage.addEventListener("pointerleave", () => { if (!closed && !dragging && !isBusy()) timerAnim.play(); });
    // đang gõ thì dừng đồng hồ; gõ xong/bỏ trống thì chạy tiếp
    stage.addEventListener("input", () => { if (isBusy()) timerAnim.pause(); });
    stage.addEventListener("focusout", () => setTimeout(() => { if (!closed && !dragging && !isBusy() && !stage.matches(":hover")) timerAnim.play(); }, 0));
    stage.addEventListener("focusin", () => timerAnim.pause());
  }

  window.__kublachHandler = (m) => { if (m && m.type === "kublach-show") show(m); };
  chrome.runtime.onMessage.addListener(window.__kublachHandler);
}
