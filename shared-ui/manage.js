// Trang "Lịch nhắc" và "Thư viện": quản lý GIF, lời nhắn và các mốc giờ. Dùng LIB (library.js) và các hàm chung trong popup.js.
(() => {
  let selected = "";                        // id GIF đang sửa
  const linesOf = (el) => el.value.split("\n").map((s) => s.trim()).filter(Boolean);


  /* ================= Thư viện ================= */
  function renderGrid() {
    const grid = $("gifGrid");
    grid.replaceChildren(...cat.scenes.map((sc) => {
      const b = mk("button", { type: "button", className: "tile" + (sc.hidden ? " off" : ""), title: sc.label });
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", sc.id === selected);
      b.dataset.id = sc.id;
      const pic = mk("span", { className: "pic" });
      pic.append(mk("img", { src: sc.thumb, alt: "", draggable: false, loading: "lazy", decoding: "async" }));
      b.append(pic, mk("span", { className: "name" }, sc.label));
      if (sc.hidden) b.append(mk("span", { className: "tag" }, "Đang ẩn"));
      b.onclick = () => {
        selected = selected === sc.id ? "" : sc.id; renderGrid(); renderEditor();
        if (selected) $("gifEditor").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      };
      return b;
    }));
  }

  function renderEditor() {
    const sc = cat.scenes.find((x) => x.id === selected);
    $("gifEditor").hidden = !sc;
    if (!sc) return;
    $("edImg").src = sc.url;
    setIfIdle($("edName"), sc.label);
    $("edKind").textContent = sc.edited ? "Đã chỉnh sửa" : "Mặc định";
    $("edOn").checked = !sc.hidden;
    const snd = $("edSound");
    snd.replaceChildren(mk("option", { value: "" }, "Mặc định"), ...cat.sounds.map((x) => mk("option", { value: x.file }, x.label)));
    snd.value = sc.soundFile;
    snd.disabled = !cat.sounds.length;
    snd.title = cat.sounds.length ? "" : "Chưa có file nào trong thư mục audio";
    setIfIdle($("edTexts"), sc.texts.join("\n"));
    $("edReset").hidden = !sc.edited;
  }

  function bindLibrary() {
    $("edName").addEventListener("change", () => LIB.setScene(selected, { label: $("edName").value }));
    $("edName").addEventListener("keydown", (e) => { if (e.key === "Enter") $("edName").blur(); });
    $("edOn").onchange = () => LIB.setScene(selected, { hidden: !$("edOn").checked || undefined });
    $("edSound").onchange = async () => {
      const id = selected;
      await LIB.setScene(id, { sound: $("edSound").value || undefined });
      cat = await LIB.catalog();
      LIB.play(cat, cat.scenes.find((x) => x.id === id));      // nghe thử ngay khi chọn
    };
    $("edSoundPlay").onclick = () => LIB.play(cat, cat.scenes.find((x) => x.id === selected));
    $("edTexts").addEventListener("input", () => {
      const id = selected;
      debounce("edTexts", () => LIB.setScene(id, { texts: linesOf($("edTexts")) }), 500);
    });
    $("edTexts").addEventListener("blur", () => LIB.setScene(selected, { texts: linesOf($("edTexts")) }));
    $("edReset").onclick = async () => { await LIB.resetScene(selected); $("edName").value = ""; $("edTexts").value = ""; };
    $("edPreview").onclick = () => send({ cmd: "preview", scene: selected });
  }

  /* ================= Lịch nhắc ================= */
  const newId = () => "s" + Date.now().toString(36);
  function saveSchedule(mut) {
    const s = JSON.parse(JSON.stringify(cat.schedule));
    mut(s);
    cat.schedule = s;                         // cập nhật ngay để các lần sửa liên tiếp không ghi đè nhau
    return LIB.setSchedule(s);
  }

  /* Ô giờ: hai ô số (giờ : phút), gõ trực tiếp, ↑/↓ để tăng giảm. Không dùng <input type=time> vì mỗi WebView xử lý một kiểu. */
  function timeField(value, onChange) {
    const wrap = mk("span", { className: "text time tf" });
    wrap.setAttribute("role", "group"); wrap.setAttribute("aria-label", "Giờ nhắc");
    const mkIn = (label) => {
      const i = mk("input", { type: "text", className: "tf-in", maxLength: 2 });
      i.setAttribute("inputmode", "numeric"); i.setAttribute("autocomplete", "off"); i.setAttribute("aria-label", label);
      return i;
    };
    const h = mkIn("Giờ"), m = mkIn("Phút"), pad = (n) => String(n).padStart(2, "0");
    [h.value, m.value] = value.split(":");
    let saved = value;
    const rd = (i, max) => { const n = parseInt(i.value, 10); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : null; };
    const commit = () => {
      const a = rd(h, 23), b = rd(m, 59);
      if (a == null || b == null) return;
      const v = pad(a) + ":" + pad(b);
      if (v !== saved) { saved = v; onChange(v); }
    };
    for (const [i, max, next] of [[h, 23, m], [m, 59, null]]) {
      i.addEventListener("focus", () => i.select());
      i.addEventListener("input", () => {
        i.value = i.value.replace(/\D/g, "").slice(0, 2);
        if (i.value.length === 2) { commit(); if (next) { next.focus(); next.select(); } }
      });
      i.addEventListener("blur", () => { const n = rd(i, max); if (n != null) i.value = pad(n); commit(); });
      i.addEventListener("keydown", (e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const n = rd(i, max) ?? 0, d = e.key === "ArrowUp" ? 1 : -1;
          i.value = pad((n + d + max + 1) % (max + 1)); i.select(); commit();
        } else if (e.key === "Enter") i.blur();
        else if (e.key === "Backspace" && !i.value && i === m) { e.preventDefault(); h.focus(); }
      });
    }
    const sep = mk("span", { className: "tf-sep" }, ":"); sep.setAttribute("aria-hidden", "true");
    const btn = mk("button", { type: "button", className: "tf-btn", title: "Chọn giờ" });
    btn.setAttribute("aria-label", "Chọn giờ"); btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/></svg>';
    const setTime = (hh, mm) => { if (hh != null) h.value = pad(hh); if (mm != null) m.value = pad(mm); commit(); };
    btn.onclick = () => (pop && pop.btn === btn ? closePop(true) : openTimePicker(btn, wrap, () => [rd(h, 23) ?? 0, rd(m, 59) ?? 0], setTime));
    wrap.append(h, sep, m, btn);
    return wrap;
  }

  /* Bảng chọn giờ: hai cột (giờ, phút) trong popover, cùng kiểu với bộ chọn GIF */
  function openTimePicker(btn, anchor, getVals, setTime) {
    closePop(false);
    const el = mk("div", { className: "pop tp" });
    const [h0, m0] = getVals();
    const cols = [["Giờ", 24, h0, (v) => setTime(v, null)], ["Phút", 60, m0, (v) => { setTime(null, v); closePop(true); }]].map(([title, n, cur, pick]) => {
      const col = mk("div", { className: "tp-col" });
      col.setAttribute("role", "listbox"); col.setAttribute("aria-label", title);
      col.append(mk("div", { className: "tp-head" }, title));
      const items = Array.from({ length: n }, (_, v) => {
        const b = mk("button", { type: "button", className: "tp-opt" }, String(v).padStart(2, "0"));
        b.setAttribute("role", "option"); b.setAttribute("aria-selected", v === cur);
        b.onclick = () => { col.querySelectorAll("[aria-selected=true]").forEach((x) => x.setAttribute("aria-selected", "false")); b.setAttribute("aria-selected", "true"); pick(v); };
        return b;
      });
      col.append(...items);
      return { col, items, cur };
    });
    el.append(...cols.map((c) => c.col)); document.body.append(el);

    const r = anchor.getBoundingClientRect(), w = el.offsetWidth, hh = el.offsetHeight;
    el.style.left = Math.max(12, Math.min(r.left, innerWidth - w - 12)) + "px";
    if (r.bottom + 4 + hh > innerHeight - 12 && r.top - 4 - hh >= 12) el.style.bottom = innerHeight - r.top + 4 + "px";
    else el.style.top = Math.min(r.bottom + 4, Math.max(12, innerHeight - hh - 12)) + "px";

    el.addEventListener("keydown", (e) => {
      const f = document.activeElement, ci = cols.findIndex((c) => c.items.includes(f));
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePop(true); return; }
      if (ci < 0 || !e.key.startsWith("Arrow")) return;
      e.preventDefault();
      const items = cols[ci].items, i = items.indexOf(f);
      let next = null;
      if (e.key === "ArrowDown") next = items[i + 1]; else if (e.key === "ArrowUp") next = items[i - 1];
      else { const oc = cols[ci + (e.key === "ArrowRight" ? 1 : -1)]; if (oc) next = oc.items.find((x) => x.getAttribute("aria-selected") === "true") || oc.items[0]; }
      if (next) { next.focus(); next.scrollIntoView({ block: "nearest" }); }
    });
    const onDown = (e) => { if (!el.contains(e.target) && !btn.contains(e.target)) closePop(false); };
    const onScroll = (e) => { if (!el.contains(e.target)) closePop(false); };
    const onAway = () => closePop(false);
    document.addEventListener("pointerdown", onDown, true); document.addEventListener("scroll", onScroll, true);
    addEventListener("resize", onAway); addEventListener("blur", onAway);
    pop = { el, btn, off: () => {
      document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("scroll", onScroll, true);
      removeEventListener("resize", onAway); removeEventListener("blur", onAway);
    } };
    btn.setAttribute("aria-expanded", "true");
    cols.forEach((c) => c.items[c.cur].scrollIntoView({ block: "center" }));
    cols[0].items[cols[0].cur].focus({ preventScroll: true });
  }

  /* Bộ chọn GIF: nút + popover lưới ảnh nằm trong cửa sổ (không dùng danh sách hệ thống bay ra ngoài app) */
  const SHUFFLE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5h2.2c2.6 0 3.6 7 6.3 7H14M2 11.5h2.2c.9 0 1.6-.9 2.2-2M9 6c.6-.9 1.3-1.5 2.1-1.5H14M12 2.5l2 2-2 2M12 9.5l2 2-2 2"/></svg>';
  let pop = null;
  function closePop(restore = true) {
    if (!pop) return;
    const { el, btn, off } = pop;
    pop = null; off(); el.remove(); btn.setAttribute("aria-expanded", "false");
    if (restore) btn.focus();
    setTimeout(() => { if (!pop) renderSchedule(); }, 0);   // vẽ lại danh sách (sắp xếp theo giờ) sau khi đóng bảng chọn
  }
  function openPicker(btn, value, onPick, { random = true } = {}) {
    closePop(false);
    const el = mk("div", { className: "pop" });
    el.setAttribute("role", "listbox"); el.setAttribute("aria-label", "Chọn ảnh GIF");
    const grid = mk("div", { className: "pop-grid" });
    const opts = [...(random ? [{ id: "", label: "Ngẫu nhiên" }] : []), ...cat.scenes.filter((sc) => random || !sc.hidden).map((sc) => ({ id: sc.id, label: sc.label, thumb: sc.thumb, hidden: sc.hidden }))];
    const buttons = opts.map((o) => {
      const b = mk("button", { type: "button", className: "pop-opt" + (o.hidden ? " off" : ""), title: o.label + (o.hidden ? " (đang ẩn)" : "") });
      b.setAttribute("role", "option"); b.setAttribute("aria-selected", o.id === value);
      if (o.thumb) b.append(mk("img", { src: o.thumb, alt: "", draggable: false, decoding: "async" }));
      else b.insertAdjacentHTML("afterbegin", SHUFFLE);
      b.append(mk("span", {}, o.label));
      b.onclick = () => { onPick(o); closePop(true); };
      return b;
    });
    grid.append(...buttons); el.append(grid); document.body.append(el);

    // đặt ngay dưới nút; hết chỗ thì lật lên trên; luôn nằm trong cửa sổ
    const r = btn.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(12, Math.min(r.left, innerWidth - w - 12)) + "px";
    if (r.bottom + 4 + h > innerHeight - 12 && r.top - 4 - h >= 12) el.style.bottom = innerHeight - r.top + 4 + "px";
    else el.style.top = Math.min(r.bottom + 4, Math.max(12, innerHeight - h - 12)) + "px";

    const move = (from, key) => {                                   // điều hướng bàn phím trong lưới
      const i = buttons.indexOf(from);
      if (key === "ArrowLeft") return buttons[i - 1];
      if (key === "ArrowRight") return buttons[i + 1];
      const rc = from.getBoundingClientRect(), dir = key === "ArrowDown" ? 1 : -1;
      let best = null, bestD = Infinity;
      for (const b of buttons) {
        const q = b.getBoundingClientRect();
        if ((q.top - rc.top) * dir <= 4) continue;
        const d = Math.abs(q.top - rc.top) * 4 + Math.abs(q.left - rc.left);
        if (d < bestD) { best = b; bestD = d; }
      }
      return best;
    };
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePop(true); return; }
      if (!e.key.startsWith("Arrow")) return;
      const next = move(document.activeElement, e.key);
      e.preventDefault();
      if (next) { next.focus(); next.scrollIntoView({ block: "nearest" }); }
    });
    const onDown = (e) => { if (!el.contains(e.target) && e.target !== btn && !btn.contains(e.target)) closePop(false); };
    const onScroll = (e) => { if (!el.contains(e.target)) closePop(false); };
    const onAway = () => closePop(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("scroll", onScroll, true);
    addEventListener("resize", onAway); addEventListener("blur", onAway);
    pop = { el, btn, off: () => {
      document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("scroll", onScroll, true);
      removeEventListener("resize", onAway); removeEventListener("blur", onAway);
    } };
    btn.setAttribute("aria-expanded", "true");
    const cur = buttons.find((b) => b.getAttribute("aria-selected") === "true") || buttons[0];
    cur.focus(); cur.scrollIntoView({ block: "nearest" });
  }

  function sceneSelect(value, onChange) {
    const wrap = mk("span", { className: "select" });
    const btn = mk("button", { type: "button", className: "pick" });
    btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-label", "Ảnh GIF");
    let cur = value;
    const draw = () => {
      const sc = cat.scenes.find((x) => x.id === cur);
      btn.replaceChildren();
      if (sc) btn.append(mk("img", { src: sc.thumb, alt: "", draggable: false }));
      else btn.insertAdjacentHTML("afterbegin", SHUFFLE);
      btn.append(mk("span", {}, sc ? sc.label : "Ngẫu nhiên"));
    };
    draw();
    btn.onclick = () => (pop && pop.btn === btn ? closePop(true) : openPicker(btn, cur, (o) => { cur = o.id; draw(); onChange(o.id); }));
    wrap.append(btn);
    return wrap;
  }

  function renderSchedule() {
    const s = cat.schedule;
    document.querySelectorAll("#schedDays button").forEach((b) => b.setAttribute("aria-pressed", s.days.includes(+b.dataset.day)));
    $("schedReset").hidden = !cat.scheduleEdited;
    const list = $("slotList");
    if (list.contains(document.activeElement) || pop) return;   // đang gõ hoặc đang mở bảng chọn thì không vẽ lại
    const rows = [...s.slots].sort((a, b) => a.at.localeCompare(b.at)).map((slot) => {
      const row = mk("div", { className: "row slot" + (slot.on ? "" : " off") });
      const sw = mk("label", { className: "switch", title: slot.on ? "Đang bật" : "Đang tắt" });
      const cb = mk("input", { type: "checkbox", checked: slot.on });
      cb.setAttribute("aria-label", `Bật mốc ${slot.at}`);
      sw.append(cb, mk("span", { className: "track" }));
      const time = timeField(slot.at, (v) => patch({ at: v }));
      const wrap = sceneSelect(slot.scene, (id) => patch({ scene: id }));
      const text = mk("input", { className: "text", value: slot.text, maxLength: 140, placeholder: "Lời nhắn (bỏ trống: dùng lời nhắn của ảnh)" });
      text.setAttribute("aria-label", "Lời nhắn");
      const del = mk("button", { type: "button", className: "icon-btn", title: "Xoá mốc này" });
      del.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
      del.setAttribute("aria-label", `Xoá mốc ${slot.at}`);

      const patch = (p) => saveSchedule((x) => Object.assign(x.slots.find((y) => y.id === slot.id) || {}, p));
      cb.onchange = () => patch({ on: cb.checked });
      text.addEventListener("input", () => debounce("slot" + slot.id, () => patch({ text: text.value }), 500));
      text.addEventListener("blur", () => patch({ text: text.value }));
      del.onclick = () => { del.blur(); saveSchedule((x) => { x.slots = x.slots.filter((y) => y.id !== slot.id); }); };
      row.append(sw, time, wrap, text, del);
      return row;
    });
    list.replaceChildren(...(rows.length ? rows : [mk("div", { className: "row empty-row" }, "Chưa có mốc nào. Bấm “Thêm mốc” để tạo.")]));
  }

  function bindSchedule() {
    document.querySelectorAll("#schedDays button").forEach((b) => b.onclick = () => saveSchedule((s) => {
      const d = +b.dataset.day;
      s.days = s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d];
    }));
    $("slotAdd").onclick = async () => {
      await saveSchedule((s) => s.slots.push({ id: newId(), on: true, at: "09:00", scene: "", text: "" }));
      document.activeElement?.blur();
    };
    $("schedReset").onclick = () => LIB.setSchedule(null);
    // rời khỏi danh sách thì vẽ lại (sắp xếp theo giờ, cập nhật trạng thái)
    $("slotList").addEventListener("focusout", () => setTimeout(() => {
      if (!$("slotList").contains(document.activeElement)) renderSchedule();
    }, 0));
  }

  window.timeField = timeField;   // dùng chung cho bảng hẹn giờ ở tab Nhắn tin
  window.scenePicker = { open: openPicker, close: closePop };   // dùng chung cho tab Nhắn tin
  let bound = false;
  document.addEventListener("catalog", () => {
    if (!bound) { bound = true; bindLibrary(); bindSchedule(); }
    if (selected && !cat.scenes.some((x) => x.id === selected)) selected = "";
    renderGrid(); renderEditor(); renderSchedule();
  });
})();
