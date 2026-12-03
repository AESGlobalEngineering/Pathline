/*
 * Renderer toolkit shared by the four pages (window.LRC): toasts and dialogs,
 * keyboard shortcuts, job editing operations and the interactive job canvas.
 * Loaded after support.js, so window.React is available.
 */
(function () {
  'use strict';
  const CC = window.CC;
  const h = (...a) => window.React.createElement(...a);

  // Motion only once the page has settled and while the window is on screen. Before that the
  // page styles arrive after the first paint (transitions would fade every border in), and a
  // hidden window pauses animations, leaving things mid-fade. Screenshot checks add ?still.
  // (A data attribute: the page runtime resets the html class list after load.)
  let settled = false;
  const motion = () => {
    const on = settled && !/[?&]still/.test(location.search) && document.visibilityState === 'visible';
    document.documentElement.dataset.motion = on ? 'on' : 'off';
  };
  motion();
  window.addEventListener('load', () => setTimeout(() => { settled = true; motion(); }, 300));
  document.addEventListener('visibilitychange', motion);

  // ------------------------------------------------------------ toasts
  let toastBox = null;
  function toast(msg, opts) {
    opts = opts || {};
    if (!toastBox) {
      toastBox = document.createElement('div');
      toastBox.className = 'lrc-toasts';
      document.body.appendChild(toastBox);
    }
    const el = document.createElement('div');
    el.className = 'lrc-toast' + (opts.kind ? ' ' + opts.kind : '');
    el.setAttribute('role', opts.kind === 'err' ? 'alert' : 'status');
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    if (opts.action) {
      const b = document.createElement('button');
      b.textContent = opts.action;
      b.onclick = () => { leave(el); opts.onAction && opts.onAction(); };
      el.appendChild(b);
    }
    toastBox.appendChild(el);
    setTimeout(() => leave(el), opts.ms || (opts.kind === 'err' ? 7000 : 3500));
  }
  // let a dialog, toast or backdrop play its exit (fonts.css .out) before it goes
  function leave(el, ms) { if (!el || !el.isConnected) return; el.classList.add('out'); setTimeout(() => el.remove(), ms || 130); }
  const fail = (err) => toast(err && err.message ? err.message : String(err), { kind: 'err' });

  // numbers and units are set in mono, words in sans
  const numCls = (v) => {
    const s = String(v === undefined || v === null ? '' : v);
    const digits = (s.match(/\d/g) || []).length;
    const letters = (s.match(/[A-Za-z]/g) || []).length;
    return digits > 0 && digits >= letters ? 'num' : '';
  };

  // ------------------------------------------------------------ theme
  // Preference 'system' | 'light' | 'dark', kept in settings.theme (and mirrored in
  // localStorage so the page paints in the right theme before settings load).
  // The resolved theme goes on <html data-theme>; theme.css does the rest.
  const THEME_KEY = 'pathline-theme';
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let themePref = 'system';
  try { themePref = localStorage.getItem(THEME_KEY) || 'system'; } catch (e) { /* storage unavailable */ }
  const themeListeners = [];
  function applyTheme() {
    const dark = themePref === 'dark' || (themePref === 'system' && !!(darkQuery && darkQuery.matches));
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    themeListeners.forEach((fn) => fn(dark));
  }
  function setTheme(pref, persist) {
    themePref = ['light', 'dark'].includes(pref) ? pref : 'system';
    try { localStorage.setItem(THEME_KEY, themePref); } catch (e) { /* storage unavailable */ }
    applyTheme();
    if (persist !== false && window.api && window.api.settings) window.api.settings.set({ theme: themePref }).catch(() => {});
  }
  applyTheme();
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', () => { if (themePref === 'system') applyTheme(); });
  if (window.api && window.api.settings) window.api.settings.get().then((s) => { if (s && s.theme && s.theme !== themePref) setTheme(s.theme, false); }).catch(() => {});
  const theme = {
    get pref() { return themePref; },
    get dark() { return document.documentElement.dataset.theme === 'dark'; },
    set: setTheme,
    // flips between light and dark (leaving 'system'); the choice is in Preferences
    toggle: () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
    onChange: (fn) => { themeListeners.push(fn); return () => themeListeners.splice(themeListeners.indexOf(fn), 1); },
    // icon paths for the theme button (sun shown in dark, moon in light)
    icons: { sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4', moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z' }
  };

  // ACI colours on screen. They are data, except ACI 7: black on a light bed and
  // white on a dark one (as in CAD), so it is painted with a theme token. Use these
  // only as CSS values (style strings, or `style` on SVG elements); exports keep
  // using CC.aciHex / CC.aciStroke.
  const aci = {
    hex: (n) => (n === 7 ? 'var(--aci7)' : CC.aciHex(n)),
    fg: (n) => (n === 7 ? 'var(--aci7-fg)' : CC.aciFg(n)),
    stroke: (n) => (n === 7 ? 'var(--aci7-stroke)' : CC.aciStroke(n))
  };

  // Engrave resolution: a choice of CC.DPI_STEPS (a value from an older job that
  // isn't one of them stays listed, so it isn't changed by opening the menu).
  // Drag a row of a process list up or down. Started from a pointerdown on
  // the row's grip (delay 0) or by pressing and holding its ⋮ button (delay
  // ms; a quick click still opens the menu). Rows are the [data-prow]
  // elements beside the one pressed and k is the row's position among them.
  // show({ i, to, dy, h } | null) draws the drag; drop(to) makes the move.
  function rowDrag(e, k, show, drop, delay) {
    if (e.button !== 0) return;
    const me = e.currentTarget.closest('[data-prow]');
    const els = [...me.parentElement.querySelectorAll('[data-prow]')];
    const rects = els.map((el) => el.getBoundingClientRect());
    const y0 = e.clientY;
    let dragging = false, moved = false, to = k;
    const start = () => { dragging = true; show({ i: k, to: k, dy: 0, h: rects[k].height }); };
    const timer = delay ? setTimeout(start, delay) : null;
    if (!delay) { e.preventDefault(); start(); }
    const move = (ev) => {
      if (!dragging) { if (Math.abs(ev.clientY - y0) > 6) clearTimeout(timer); return; }
      const dy = Math.max(rects[0].top - rects[k].top, Math.min(rects[rects.length - 1].bottom - rects[k].bottom, ev.clientY - y0));
      if (Math.abs(dy) > 2) moved = true;
      const mid = (rects[k].top + rects[k].bottom) / 2 + dy;
      to = rects.findIndex((r) => mid < r.bottom);
      if (to < 0) to = rects.length - 1;
      show({ i: k, to, dy, h: rects[k].height });
    };
    const up = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!dragging) return;
      // a hold-and-drag release would also click the ⋮ button: swallow that click
      if (delay || moved) {
        const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', stop, true);
        setTimeout(() => window.removeEventListener('click', stop, true), 300);
      }
      show(null);
      if (to !== k) drop(to);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  // How a row looks while a drag (from rowDrag) is going on: the held row
  // follows the pointer, the rows it passes make room.
  function rowDragStyle(d, k) {
    const lifted = !!d && d.i === k;
    const shift = !d ? 0 : lifted ? d.dy : d.i < k && k <= d.to ? -d.h : d.to <= k && k < d.i ? d.h : 0;
    return { lifted, dragT: shift ? 'translateY(' + shift + 'px)' : 'none', dragZ: lifted ? 2 : 'auto', dragSh: lifted ? 'var(--shadow-pop)' : 'none' };
  }
  function dpiSelect(value, onPick, opts) {
    const h = window.React.createElement;
    const cur = Number(value) || 500;
    const list = CC.DPI_STEPS.includes(cur) ? CC.DPI_STEPS : CC.DPI_STEPS.concat(cur).sort((a, b) => a - b);
    return h('select', {
      className: 'dd' + (opts && opts.cls ? ' ' + opts.cls : ''), value: String(cur), disabled: !!(opts && opts.disabled), 'aria-label': 'Engrave resolution (DPI)',
      style: { width: '100%' }, onChange: (e) => onPick(Number(e.target.value))
    }, list.map((d) => h('option', { key: d, value: String(d) }, d + ' DPI')));
  }

  // ------------------------------------------------------------ dialogs
  // fields: [{ key, label, type: text|password|textarea|number|select|seg|check|info|note|custom, value, options, unit, full, warn, rows, placeholder, code }]
  // (code: a one-time code field: digits, no autofill but the code's own)
  // custom: { mount(el, box) } fills its own element (e.g. Add machine's list of machines found);
  // box.setValue(key, value) changes another field from there.
  // buttons: [{ label, value, primary, danger }] — resolves { button, values } or null on cancel.
  function dialog(spec) {
    return new Promise((resolve) => {
      const scrim = document.createElement('div');
      scrim.className = 'lrc-scrim';
      const box = document.createElement('div');
      box.className = 'lrc-dlg';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', spec.title || 'Dialog');
      const values = {};
      const add = (tag, cls, text) => {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text !== undefined) el.textContent = text;
        return el;
      };
      if (spec.title) box.appendChild(add('h2', '', spec.title));
      if (spec.message) box.appendChild(add('p', '', spec.message));
      let row = null;
      const inputs = [];
      const setters = {};
      box.setValue = (key, v) => { values[key] = v; if (setters[key]) setters[key](v); };
      const mounts = [];
      (spec.fields || []).forEach((f) => {
        values[f.key] = f.value;
        if (f.type === 'custom') {
          const el = add('div', 'custom full');
          if (f.real) el.dataset.real = '1';
          if (f.sim) el.dataset.sim = '1';
          if (f.hidden) el.style.display = 'none';
          if (f.label) el.appendChild(add('span', 'lbl', f.label));
          box.appendChild(el);
          row = null;
          if (f.mount) mounts.push(() => f.mount(el, box));
          return;
        }
        if (f.type === 'note') {
          box.appendChild(add('div', 'note' + (f.warn ? ' warn' : ''), f.label));
          row = null;
          return;
        }
        if (f.type === 'table') {
          const t = add('table');
          f.rows.forEach(([a, b]) => {
            const tr = add('tr');
            tr.appendChild(add('td', '', a));
            tr.appendChild(add('td', numCls(b), b));
            t.appendChild(tr);
          });
          box.appendChild(t);
          row = null;
          return;
        }
        const wrap = add('label', f.full || f.type === 'seg' || f.type === 'select' && f.full !== false ? 'full' : '');
        // fields a page may switch on and off (e.g. Add machine: only for a real machine)
        if (f.real) wrap.dataset.real = '1';
        if (f.sim) wrap.dataset.sim = '1';
        if (f.hidden) wrap.style.display = 'none';
        if (f.type === 'check') {
          wrap.className = 'chk full';
          const c = add('input');
          c.type = 'checkbox';
          c.checked = !!f.value;
          c.onchange = () => { values[f.key] = c.checked; };
          wrap.appendChild(c);
          wrap.appendChild(add('span', '', f.label));
        } else {
          wrap.appendChild(add('span', 'lbl', f.label));
          if (f.type === 'seg') {
            const seg = add('div', 'seg');
            seg.setAttribute('role', 'radiogroup');
            f.options.forEach((o) => {
              const ov = typeof o === 'object' ? o.value : o;
              const b = add('button', ov === f.value ? 'on' : '', typeof o === 'object' ? o.label : o);
              b.type = 'button';
              b.setAttribute('role', 'radio');
              if (o.disabled) b.disabled = true;
              b.onclick = (e) => {
                e.preventDefault();
                values[f.key] = ov;
                [...seg.children].forEach((c) => c.classList.toggle('on', c === b));
                if (f.onChange) f.onChange(ov, values, box);
              };
              seg.appendChild(b);
            });
            wrap.appendChild(seg);
          } else {
            const fld = add('span', f.type === 'textarea' ? 'fld area' : 'fld');
            let inp;
            if (f.type === 'textarea') {
              inp = add('textarea');
              inp.rows = f.rows || 4;
              inp.value = f.value || '';
              if (f.placeholder) inp.placeholder = f.placeholder;
              inp.oninput = () => { values[f.key] = inp.value; };
              // Enter makes a new line here instead of pressing the default button
              inp.onkeydown = (e) => { if (e.key === 'Enter') e.stopPropagation(); };
            } else if (f.type === 'select') {
              inp = add('select');
              f.options.forEach((o) => {
                const opt = add('option', '', typeof o === 'object' ? o.label : o);
                opt.value = typeof o === 'object' ? o.value : o;
                if (opt.value === String(f.value)) opt.selected = true;
                inp.appendChild(opt);
              });
              inp.onchange = () => { values[f.key] = inp.value; };
            } else {
              inp = add('input', f.type === 'number' ? '' : 'sans');
              inp.type = f.type === 'password' ? 'password' : 'text';
              if (f.type === 'password' || f.code) { inp.autocomplete = f.code ? 'one-time-code' : 'off'; inp.spellcheck = false; }
              if (f.code) { inp.inputMode = 'numeric'; inp.classList.add('mono'); }
              inp.value = f.value === undefined || f.value === null ? '' : String(f.value);
              if (f.placeholder) inp.placeholder = f.placeholder;
              inp.oninput = () => { values[f.key] = f.type === 'number' ? inp.value : inp.value; if (f.onInput) f.onInput(inp.value, values, box); };
              setters[f.key] = (v) => { inp.value = v === undefined || v === null ? '' : String(v); };
            }
            inputs.push(inp);
            fld.appendChild(inp);
            if (f.unit) fld.appendChild(add('span', 'lbl', f.unit));
            wrap.appendChild(fld);
          }
        }
        if (wrap.classList.contains('full')) { box.appendChild(wrap); row = null; }
        else {
          if (!row) { row = add('div', 'row'); box.appendChild(row); }
          row.appendChild(wrap);
          if (row.children.length >= 2) row = null;
        }
      });
      const btns = add('div', 'btns');
      const buttons = spec.buttons || [{ label: 'Cancel', value: null }, { label: 'OK', value: 'ok', primary: true }];
      const close = (val) => {
        leave(scrim);
        document.removeEventListener('keydown', onKey, true);
        if (val === null || val === undefined) return resolve(null);
        const out = {};
        for (const f of spec.fields || []) out[f.key] = f.type === 'number' ? parseFloat(String(values[f.key]).replace(',', '.')) : values[f.key];
        resolve({ button: val, values: out });
      };
      buttons.forEach((b) => {
        const el = add('button', b.primary ? 'primary' : b.danger ? 'danger' : '', b.label);
        el.type = 'button';
        el.onclick = () => close(b.value);
        btns.appendChild(el);
      });
      // a custom field can end the dialog itself (Add machine → Machines in your workshop)
      box.close = (val) => close(val);
      box.appendChild(btns);
      const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); }
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
          e.stopPropagation(); e.preventDefault();
          const p = buttons.find((b) => b.primary || b.danger);
          if (p) close(p.value);
        }
      };
      document.addEventListener('keydown', onKey, true);
      scrim.appendChild(box);
      scrim.onmousedown = (e) => { if (e.target === scrim) close(null); };
      document.body.appendChild(scrim);
      mounts.forEach((fn) => fn());
      setTimeout(() => (spec.noFocus ? btns.lastChild.focus() : inputs[0] ? (inputs[0].focus(), inputs[0].select && inputs[0].select()) : btns.lastChild.focus()), 0);
    });
  }
  const confirm = async (title, message, okLabel, danger) => {
    const r = await dialog({ title, message, buttons: [{ label: 'Cancel', value: null }, { label: okLabel || 'OK', value: 'ok', primary: !danger, danger: !!danger }] });
    return !!r;
  };

  // ------------------------------------------------------------ send dialog
  // opts: { title, rows: [[k, v]], via: 'Ethernet'|'Local', blocked: [msg], warnings: [msg],
  //         check(): Promise (rejects when the machine doesn't answer), send(via): Promise<result|null>,
  //         doneLabel(result), localOnly (no Ethernet: a simulated machine) }
  function sendDialog(opts) {
    return new Promise((resolve) => {
      const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
      const scrim = el('div', 'lrc-scrim');
      const box = el('div', 'lrc-dlg');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', opts.title);
      box.appendChild(el('h2', '', opts.title));
      const t = el('table');
      opts.rows.forEach(([a, b]) => { const tr = el('tr'); tr.appendChild(el('td', '', a)); tr.appendChild(el('td', numCls(b), b)); t.appendChild(tr); });
      box.appendChild(t);
      let via = opts.via === 'Ethernet' && !opts.localOnly ? 'Ethernet' : 'Local';
      const wrap = el('label', 'full');
      wrap.appendChild(el('span', 'lbl', 'Send via'));
      const seg = el('div', 'seg');
      seg.setAttribute('role', 'radiogroup');
      const segBtns = [['Ethernet', 'Ethernet'], ['Local', 'Save locally']].map(([v, l]) => {
        const b = el('button', v === via ? 'on' : '', l);
        b.type = 'button';
        b.setAttribute('role', 'radio');
        if (v === 'Ethernet' && opts.localOnly) { b.disabled = true; b.title = 'A simulated machine has nothing to connect to'; }
        b.onclick = (e) => { e.preventDefault(); if (busy) return; via = v; segBtns.forEach((x) => x.classList.toggle('on', x === b)); refresh(); };
        seg.appendChild(b);
        return b;
      });
      wrap.appendChild(seg);
      box.appendChild(wrap);
      const status = el('div');
      box.appendChild(status);
      const bar = el('div', 'lrc-progress');
      bar.appendChild(el('div'));
      bar.style.display = 'none';
      box.appendChild(bar);
      const btns = el('div', 'btns');
      const cancel = el('button', '', 'Cancel');
      const go = el('button', 'primary', '');
      cancel.type = go.type = 'button';
      btns.appendChild(cancel);
      btns.appendChild(go);
      box.appendChild(btns);

      let busy = false, online = null, checkErr = '', sent = null, sendErr = '', checking = false, overDone = false;
      const note = (cls, text, action) => {
        const n = el('div', 'note ' + cls, text);
        if (action) { const a = el('button', '', action.l); a.type = 'button'; a.onclick = action.run; n.appendChild(a); }
        status.appendChild(n);
      };
      function refresh() {
        status.innerHTML = '';
        if (sent) {
          note('ok', opts.doneLabel ? opts.doneLabel(sent, via) : 'Sent');
        } else {
          (opts.blocked || []).forEach((m) => note('err', m));
          if (sendErr) note('err', sendErr);
          else if (via === 'Ethernet' && online === false) note('err', 'Connection failed — ' + checkErr, { l: 'Try again', run: () => runCheck() });
          if (via === 'Ethernet' && checking) note('muted', 'Checking connection…');
          (opts.warnings || []).forEach((m) => note('warn', m));
          // job settings that differ from the material presets: say so here, with a way back, instead of a dialog first
          if (opts.overrides && !overDone) note('warn', opts.overrides.text, { l: opts.overrides.label || 'Revert', run: async () => { if (busy) return; await opts.overrides.revert(); overDone = true; refresh(); } });
        }
        go.textContent = sent ? 'Done' : busy ? (via === 'Ethernet' ? 'Sending…' : 'Saving…') : via === 'Ethernet' ? opts.sendLabel || 'Send' : 'Save…';
        go.disabled = !sent && (busy || (opts.blocked || []).length > 0 || (via === 'Ethernet' && online !== true));
        cancel.disabled = busy;
        cancel.style.display = sent ? 'none' : '';
      }
      async function runCheck() {
        checking = true; online = null; sendErr = ''; refresh();
        try { await opts.check(); online = true; } catch (err) { online = false; checkErr = err.message; }
        checking = false;
        refresh();
      }
      const close = (val) => { leave(scrim); document.removeEventListener('keydown', onKey, true); resolve(val); };
      const onKey = (e) => {
        if (e.key === 'Escape' && !busy) { e.stopPropagation(); close(sent); }
        // Enter sends (or closes once sent), like the main button, unless a button has focus
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && !go.disabled) { e.stopPropagation(); e.preventDefault(); go.click(); }
      };
      cancel.onclick = () => close(null);
      go.onclick = async () => {
        if (sent) return close(sent);
        busy = true; sendErr = '';
        if (via === 'Ethernet') {
          bar.style.display = '';
          bar.classList.remove('done');
          bar.firstChild.style.width = '0';
          requestAnimationFrame(() => requestAnimationFrame(() => { bar.firstChild.style.width = '88%'; }));
        }
        refresh();
        try {
          const r = await opts.send(via);
          busy = false;
          if (!r) { bar.style.display = 'none'; refresh(); return; } // save window cancelled
          sent = r;
          bar.style.display = via === 'Ethernet' ? '' : 'none';
          bar.classList.add('done');
          refresh();
          setTimeout(() => { if (document.body.contains(scrim)) close(sent); }, 1600);
        } catch (err) {
          busy = false;
          bar.style.display = 'none';
          sendErr = (via === 'Ethernet' && err.offline ? 'Connection failed — ' : '') + err.message;
          if (err.offline) online = false;
          refresh();
        }
      };
      document.addEventListener('keydown', onKey, true);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      refresh();
      if (opts.check) runCheck(); else { online = true; refresh(); }
    });
  }

  // ------------------------------------------------------------ keyboard
  function keys(map) {
    const onKey = (e) => {
      if (document.querySelector('.lrc-scrim')) return;
      const t = e.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const k = (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.altKey ? 'Alt+' : '') + (e.key.length === 1 ? e.key.toUpperCase() : e.key);
      const fn = map[k];
      if (!fn) return;
      if (typing && !k.startsWith('Ctrl+') && !/^F\d+$/.test(e.key)) return;
      if (typing && ['Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y'].includes(k)) return;
      e.preventDefault();
      fn(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }

  // ------------------------------------------------------------ context menu
  // items: { l, k, run, off } | '-' | { swatches: [{ n, hex, on, title, run }], label, other }
  let openMenu = null;
  function closeMenu() {
    if (openMenu) { openMenu.remove(); openMenu = null; }
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onMenuKey, true);
  }
  function onOutside(e) { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }
  function onMenuKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }
  function contextMenu(x, y, items) {
    closeMenu();
    const m = document.createElement('div');
    m.setAttribute('role', 'menu');
    m.className = 'lrc-menu';
    for (const it of items) {
      if (it === '-') {
        const s = document.createElement('div');
        s.setAttribute('role', 'separator');
        s.className = 'sep';
        m.appendChild(s);
        continue;
      }
      if (it.swatches) {
        const wrap = document.createElement('div');
        wrap.className = 'sw-wrap';
        const lab = document.createElement('div');
        lab.textContent = it.label || 'Colour';
        lab.className = 'sw-lbl';
        wrap.appendChild(lab);
        const row = document.createElement('div');
        row.className = 'sw-row';
        for (const sw of it.swatches) {
          const b = document.createElement('button');
          b.type = 'button';
          b.title = sw.title || 'ACI ' + sw.n;
          b.setAttribute('aria-label', b.title);
          b.textContent = sw.n;
          b.className = 'aci' + (sw.on ? ' on' : '');
          // the swatch is the real ACI colour (ACI 7 follows the theme)
          b.style.background = aci.hex(sw.n);
          b.style.color = aci.fg(sw.n);
          b.onclick = () => { closeMenu(); sw.run(); };
          row.appendChild(b);
        }
        if (it.other) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = 'ACI #';
          b.className = 'aci-other';
          b.onclick = () => { closeMenu(); it.other(); };
          row.appendChild(b);
        }
        wrap.appendChild(row);
        m.appendChild(wrap);
        continue;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.disabled = !!it.off;
      b.className = 'mi';
      const l = document.createElement('span');
      l.textContent = it.l;
      b.appendChild(l);
      if (it.k) {
        const k = document.createElement('span');
        k.textContent = it.k;
        k.className = 'k';
        b.appendChild(k);
      }
      b.onclick = () => { closeMenu(); if (!it.off) it.run(); };
      m.appendChild(b);
    }
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
    m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
    openMenu = m;
    setTimeout(() => {
      document.addEventListener('pointerdown', onOutside, true);
      document.addEventListener('keydown', onMenuKey, true);
    }, 0);
  }

  // Ask before leaving a page with unsaved edits (links between pages).
  function guardNav(isDirty, save) {
    let leaving = false;
    const onClick = async (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (!a || !isDirty() || a.getAttribute('href').startsWith('#')) return;
      e.preventDefault();
      e.stopPropagation();
      const r = await dialog({ title: 'Save changes?', message: 'You have unsaved changes on this page.', buttons: [{ label: 'Cancel', value: null }, { label: "Don't save", value: 'drop' }, { label: 'Save', value: 'save', primary: true }] });
      if (!r) return;
      if (r.button === 'save') {
        try { await save(); } catch (err) { return fail(err); }
      }
      leaving = true;
      location.href = a.href;
    };
    // closing the window (or reloading) with unsaved changes: main asks before it lets go
    const onBefore = (e) => { if (!leaving && isDirty()) { e.preventDefault(); e.returnValue = ''; } };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBefore);
    return () => { document.removeEventListener('click', onClick, true); window.removeEventListener('beforeunload', onBefore); };
  }

  // clipboard shared between pages for the session
  const clip = {
    get() { try { return JSON.parse(sessionStorage.getItem('lrc-clip') || 'null'); } catch (e) { return null; } },
    set(v) { try { sessionStorage.setItem('lrc-clip', JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };

  // ------------------------------------------------------------ job operations
  // All operations take a job and a list of selected ids and return a new job
  // (and sometimes a new selection); nothing mutates in place.
  const ops = {};
  const byId = (job) => new Map(job.entities.map((e) => [e.id, e]));
  ops.expand = (job, ids) => {
    const groups = new Set(job.entities.filter((e) => ids.includes(e.id) && e.group).map((e) => e.group));
    const off = ops.offAci(job);
    return job.entities.filter((e) => ids.includes(e.id) || (e.group && groups.has(e.group) && !off.has(e.aci))).map((e) => e.id);
  };
  // colours of processes hidden on the canvas (eye icon). Only the eye blocks
  // selection: objects of a process with output off are drawn faded and aren't
  // sent, but can still be selected, moved and recoloured.
  ops.offAci = (job) => new Set(job.processes.filter((p) => p.hidden).flatMap((p) => p.aci || []));
  // everything that can be selected (visible, and its process not hidden with the eye)
  ops.pickableIds = (job) => { const off = ops.offAci(job); return job.entities.filter((e) => !e.hidden && !off.has(e.aci)).map((e) => e.id); };
  ops.selected = (job, ids) => {
    const set = new Set(ids);
    return job.entities.filter((e) => set.has(e.id));
  };
  ops.editable = (job, ids) => ops.selected(job, ids).filter((e) => !e.locked);
  const mapSel = (job, ids, fn) => {
    const set = new Set(ops.editable(job, ids).map((e) => e.id));
    return { ...job, entities: job.entities.map((e) => (set.has(e.id) ? fn(e) : e)) };
  };
  ops.selBox = (job, ids) => CC.boxOf(ops.selected(job, ids));
  ops.translate = (job, ids, dx, dy) => mapSel(job, ids, (e) => CC.translate(e, dx, dy));
  ops.remove = (job, ids) => {
    const set = new Set(ops.editable(job, ids).map((e) => e.id));
    return { ...job, entities: job.entities.filter((e) => !set.has(e.id)) };
  };
  // Names for copies: "Ring" → "Ring 2", "Ring 3"… numbered on from the
  // highest number already used for that name in the job.
  ops.copyNamer = (entities) => {
    const top = new Map();
    const split = (n) => { const m = /^(.*\S) (\d+)$/.exec(n || ''); return m ? [m[1], Number(m[2])] : [n || 'Object', 1]; };
    for (const e of entities) { const [b, k] = split(e.name); top.set(b, Math.max(top.get(b) || 1, k)); }
    return (name) => { const [b] = split(name); const k = (top.get(b) || 1) + 1; top.set(b, k); return b + ' ' + k; };
  };
  // a copy is a new, independent object (it doesn't belong to the original's array)
  const freshCopy = (e, gmap, nm) => {
    const { array, arrayOf, ...rest } = e;
    return { ...rest, id: CC.uid('e'), name: nm ? nm(e.name) : e.name, group: e.group ? (gmap[e.group] = gmap[e.group] || CC.uid('g')) : null, locked: false };
  };
  ops.duplicate = (job, ids, dx, dy) => {
    const gmap = {}, nm = ops.copyNamer(job.entities);
    const copies = ops.selected(job, ids).map((e) => CC.translate(freshCopy(e, gmap, nm), dx === undefined ? 5 : dx, dy === undefined ? 5 : dy));
    return { job: { ...job, entities: job.entities.concat(copies) }, sel: copies.map((e) => e.id) };
  };
  ops.paste = (job, ents, at) => {
    const gmap = {}, nm = ops.copyNamer(job.entities);
    const b = CC.boxOf(ents);
    const dx = at ? at[0] - b.x0 : 5, dy = at ? at[1] - b.y0 : 5;
    // after a cut the name is free again, so the pasted object keeps it
    const taken = new Set(job.entities.map((e) => e.name));
    const copies = ents.map((e) => CC.translate(freshCopy(e, gmap, taken.has(e.name) ? nm : null), dx, dy));
    return { job: { ...job, entities: job.entities.concat(copies) }, sel: copies.map((e) => e.id) };
  };
  ops.align = (job, ids, how, ref) => {
    const sel = ops.editable(job, ids);
    if (!sel.length) return job;
    const B = sel.length > 1 && !ref ? CC.boxOf(sel) : ref;
    // align each group as one unit
    const units = new Map();
    sel.forEach((e) => { const k = e.group || e.id; if (!units.has(k)) units.set(k, []); units.get(k).push(e); });
    const moves = new Map();
    for (const list of units.values()) {
      const b = CC.boxOf(list);
      let dx = 0, dy = 0;
      if (how === 'left') dx = B.x0 - b.x0;
      if (how === 'right') dx = B.x1 - b.x1;
      if (how === 'centre') dx = (B.x0 + B.x1) / 2 - (b.x0 + b.x1) / 2;
      if (how === 'top') dy = B.y0 - b.y0;
      if (how === 'bottom') dy = B.y1 - b.y1;
      if (how === 'middle') dy = (B.y0 + B.y1) / 2 - (b.y0 + b.y1) / 2;
      list.forEach((e) => moves.set(e.id, [dx, dy]));
    }
    return { ...job, entities: job.entities.map((e) => (moves.has(e.id) ? CC.translate(e, ...moves.get(e.id)) : e)) };
  };
  ops.distribute = (job, ids, axis) => {
    const sel = ops.editable(job, ids);
    const units = new Map();
    sel.forEach((e) => { const k = e.group || e.id; if (!units.has(k)) units.set(k, []); units.get(k).push(e); });
    const list = [...units.values()].map((l) => ({ l, b: CC.boxOf(l) }));
    if (list.length < 3) return job;
    const lo = axis === 'x' ? 'x0' : 'y0', hi = axis === 'x' ? 'x1' : 'y1';
    list.sort((a, b) => a.b[lo] - b.b[lo]);
    const total = list.reduce((s, u) => s + (u.b[hi] - u.b[lo]), 0);
    const span = list[list.length - 1].b[hi] - list[0].b[lo];
    const gap = (span - total) / (list.length - 1);
    let at = list[0].b[lo];
    const moves = new Map();
    list.forEach((u) => {
      const d = at - u.b[lo];
      u.l.forEach((e) => moves.set(e.id, axis === 'x' ? [d, 0] : [0, d]));
      at += u.b[hi] - u.b[lo] + gap;
    });
    return { ...job, entities: job.entities.map((e) => (moves.has(e.id) ? CC.translate(e, ...moves.get(e.id)) : e)) };
  };
  ops.mirror = (job, ids, axis) => {
    const b = CC.boxOf(ops.editable(job, ids));
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    return mapSel(job, ids, (e) => {
      const m = CC.scaleAbout(e, axis === 'h' ? -1 : 1, axis === 'v' ? -1 : 1, cx, cy);
      return { ...m, paths: m.paths.map((p) => ({ ...p, p: p.p.slice().reverse() })) };
    });
  };
  ops.rotate = (job, ids, deg) => {
    const b = CC.boxOf(ops.editable(job, ids));
    return mapSel(job, ids, (e) => ({ ...CC.rotateAbout(e, deg, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2), rot: ((e.rot || 0) + deg) % 360 }));
  };
  ops.scale = (job, ids, sx, sy, cx, cy) => mapSel(job, ids, (e) => CC.scaleAbout(e, sx, sy, cx, cy));
  // Scale the selection by k about its top left (X and Y stay put). Each object
  // remembers the size it had before the first such scaling (size0), for Revert.
  const sizeOf = (e) => { const b = CC.entityBox(e); return [b.x1 - b.x0, b.y1 - b.y0]; };
  ops.scaleBy = (job, ids, k) => {
    const set = new Set(ids);
    const b = CC.boxOf(job.entities.filter((e) => set.has(e.id)));
    if (!CC.boxValid(b)) return job;
    const kept = { ...job, entities: job.entities.map((e) => (set.has(e.id) && !e.size0 ? { ...e, size0: sizeOf(e) } : e)) };
    return ops.scale(kept, ids, k, k, b.x0, b.y0);
  };
  // the factor Revert would scale the selection by (1: nothing to revert)
  ops.revertFactor = (job, ids) => {
    const set = new Set(ids);
    const e = job.entities.find((x) => set.has(x.id) && x.size0);
    if (!e) return 1;
    const [w, h] = sizeOf(e), [w0, h0] = e.size0;
    const k = w > 1e-9 && w0 > 0 ? w0 / w : h > 1e-9 && h0 > 0 ? h0 / h : 1;
    return Math.abs(k - 1) < 1e-9 ? 1 : k;
  };
  // back to the size before ×0.1 / ×10 (and any resizing since)
  ops.revertScale = (job, ids) => {
    const k = ops.revertFactor(job, ids);
    const set = new Set(ids);
    const b = CC.boxOf(job.entities.filter((e) => set.has(e.id)));
    const j = k === 1 || !CC.boxValid(b) ? job : ops.scale(job, ids, k, k, b.x0, b.y0);
    return { ...j, entities: j.entities.map((e) => (set.has(e.id) && e.size0 ? (({ size0, ...rest }) => rest)(e) : e)) };
  };
  ops.order = (job, ids, how) => {
    const set = new Set(ids);
    const sel = job.entities.filter((e) => set.has(e.id));
    const rest = job.entities.filter((e) => !set.has(e.id));
    if (how === 'front') return { ...job, entities: rest.concat(sel) };
    if (how === 'back') return { ...job, entities: sel.concat(rest) };
    const list = job.entities.slice();
    const idx = list.map((e, i) => (set.has(e.id) ? i : -1)).filter((i) => i >= 0);
    if (how === 'forward') for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; if (i < list.length - 1 && !set.has(list[i + 1].id)) [list[i], list[i + 1]] = [list[i + 1], list[i]]; }
    if (how === 'backward') for (const i of idx) { if (i > 0 && !set.has(list[i - 1].id)) [list[i], list[i - 1]] = [list[i - 1], list[i]]; }
    return { ...job, entities: list };
  };
  ops.group = (job, ids) => {
    const g = CC.uid('g');
    return { ...job, entities: job.entities.map((e) => (ids.includes(e.id) ? { ...e, group: g } : e)) };
  };
  ops.ungroup = (job, ids) => ({ ...job, entities: job.entities.map((e) => (ids.includes(e.id) ? { ...e, group: null } : e)) });
  ops.setAci = (job, ids, aci) => mapSel(job, ids, (e) => ({ ...e, aci }));
  ops.setFlag = (job, ids, k, v) => ({ ...job, entities: job.entities.map((e) => (ids.includes(e.id) ? { ...e, [k]: v } : e)) });
  // Absolute position/size of the selection (Objects panel fields).
  ops.setProps = (job, ids, p) => {
    const b = CC.boxOf(ops.editable(job, ids));
    if (!CC.boxValid(b)) return job;
    let out = job;
    const w = b.x1 - b.x0, hh = b.y1 - b.y0;
    if (p.w !== undefined && w > 0 && p.w > 0) out = ops.scale(out, ids, p.w / w, p.lock ? p.w / w : 1, b.x0, b.y0);
    if (p.h !== undefined && hh > 0 && p.h > 0) out = ops.scale(out, ids, p.lock ? p.h / hh : 1, p.h / hh, b.x0, b.y0);
    if (p.rot !== undefined) {
      const cur = (ops.selected(job, ids)[0] || {}).rot || 0;
      if (p.rot - cur) out = ops.rotate(out, ids, p.rot - cur);
    }
    const nb = CC.boxOf(ops.selected(out, ids));
    if (p.x !== undefined || p.y !== undefined) out = ops.translate(out, ids, p.x !== undefined ? p.x - nb.x0 : 0, p.y !== undefined ? p.y - nb.y0 : 0);
    return out;
  };

  // Clipper-based boolean / offset (closed paths only), in micrometres.
  const S = 1000;
  const toClip = (paths) => paths.map((p) => p.p.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })));
  const fromClip = (polys) => polys.filter((p) => p.length > 2).map((p) => ({ p: p.map((q) => [q.X / S, q.Y / S]), c: true }));
  ops.weld = (job, ids) => {
    const CL = window.ClipperLib;
    const sel = ops.editable(job, ids).filter((e) => e.paths.some((p) => p.c));
    if (sel.length < 2) throw new Error('Select two or more closed shapes to weld');
    const c = new CL.Clipper();
    sel.forEach((e) => c.AddPaths(toClip(e.paths.filter((p) => p.c)), CL.PolyType.ptSubject, true));
    const out = new CL.Paths();
    c.Execute(CL.ClipType.ctUnion, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    const paths = fromClip(out);
    const set = new Set(sel.map((e) => e.id));
    const ent = { id: CC.uid('e'), name: 'Welded shape', type: 'Welded shape', aci: sel[0].aci, paths };
    return { job: { ...job, entities: job.entities.filter((e) => !set.has(e.id)).concat(ent) }, sel: [ent.id] };
  };
  ops.offset = (job, ids, delta) => {
    const CL = window.ClipperLib;
    const sel = ops.selected(job, ids);
    const co = new CL.ClipperOffset(2, 0.25 * S);
    sel.forEach((e) => e.paths.forEach((p) => co.AddPath(toClip([p])[0], CL.JoinType.jtRound, p.c ? CL.EndType.etClosedPolygon : CL.EndType.etOpenRound)));
    const out = new CL.Paths();
    co.Execute(out, delta * S);
    const paths = fromClip(out);
    if (!paths.length) throw new Error('The offset removed the whole shape — use a smaller inward offset');
    const ent = { id: CC.uid('e'), name: 'Offset ' + (delta > 0 ? '+' : '') + delta + ' mm', type: 'Offset path', aci: sel[0] ? sel[0].aci : 7, paths };
    return { job: { ...job, entities: job.entities.concat(ent) }, sel: [ent.id] };
  };
  // Arrays stay editable. The original objects carry the settings
  // (array: { id, cols, rows, gx, gy }) and every copy carries arrayOf: id, so
  // running Array again on any part of it replaces the copies instead of adding
  // more. 1 × 1 removes them.
  // The array the selection belongs to (with its original objects), or null.
  ops.arrayOf = (job, ids) => {
    const set = new Set(ids);
    const hit = job.entities.find((e) => set.has(e.id) && (e.array || e.arrayOf));
    if (!hit) return null;
    const id = hit.array ? hit.array.id : hit.arrayOf;
    const src = job.entities.filter((e) => e.array && e.array.id === id);
    if (!src.length) return null;
    return { id, src: src.map((e) => e.id), cols: src[0].array.cols, rows: src[0].array.rows, gx: src[0].array.gx, gy: src[0].array.gy, copies: job.entities.filter((e) => e.arrayOf === id).length };
  };
  ops.array = (job, ids, cols, rows, gx, gy) => {
    const existing = ops.arrayOf(job, ids);
    const id = existing ? existing.id : CC.uid('a');
    const srcIds = existing ? existing.src : ids;
    // editing: the old copies go, the originals get the new settings
    let base = existing ? job.entities.filter((e) => e.arrayOf !== id) : job.entities;
    const single = cols * rows <= 1;
    base = base.map((e) => {
      if (!srcIds.includes(e.id)) return e;
      if (single) { const { array, ...rest } = e; return rest; }
      return { ...e, array: { id, cols, rows, gx, gy } };
    });
    const sel = base.filter((e) => srcIds.includes(e.id));
    const b = CC.boxOf(sel);
    const w = b.x1 - b.x0, hh = b.y1 - b.y0;
    const add = [], nm = ops.copyNamer(base);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (!r && !c) continue;
      const gmap = {};
      sel.forEach((e) => add.push({ ...CC.translate(freshCopy(e, gmap, nm), c * (w + gx), r * (hh + gy)), arrayOf: id }));
    }
    return { job: { ...job, entities: base.concat(add) }, sel: srcIds.concat(add.map((e) => e.id)), removed: existing ? existing.copies : 0, added: add.length };
  };
  // How many copies of the selection fit an area (and where they go).
  ops.fillPlan = (job, ids, area, spacing, margin) => {
    const b = CC.boxOf(ops.selected(job, ids));
    const w = b.x1 - b.x0, hh = b.y1 - b.y0;
    if (!(w > 0 || hh > 0)) return { cols: 0, rows: 0, per: 0, w, h: hh };
    const W = area.w - 2 * margin, H = area.h - 2 * margin;
    const cols = Math.max(0, Math.floor((W + spacing) / (w + spacing)));
    const rows = Math.max(0, Math.floor((H + spacing) / (hh + spacing)));
    return { cols, rows, per: cols * rows, w, h: hh, x0: area.x + margin, y0: area.y + margin };
  };
  // Fill: place `count` copies (or as many as fit) over one or more areas.
  // areas: list of {x, y, w, h, bed} tried in order.
  ops.fill = (job, ids, areas, count, spacing, margin) => {
    const sel = ops.selected(job, ids);
    const b = CC.boxOf(sel);
    const placed = [];
    let need = count;
    const add = [];
    for (const area of areas) {
      const plan = ops.fillPlan(job, ids, area, spacing, margin);
      for (let r = 0; r < plan.rows; r++) for (let c = 0; c < plan.cols; c++) {
        if (need !== null && placed.length >= need) break;
        const x = plan.x0 + c * (plan.w + spacing), y = plan.y0 + r * (plan.h + spacing);
        placed.push([x, y, area.bed || 0]);
      }
    }
    // the first copy is the original, moved into place
    const gmapFirst = {}, nm = ops.copyNamer(job.entities);
    let out = job;
    placed.forEach(([x, y, bed], i) => {
      if (i === 0) {
        out = ops.translate(out, ids, x - b.x0, y - b.y0);
        out = { ...out, entities: out.entities.map((e) => (ids.includes(e.id) ? { ...e, bed } : e)) };
        return;
      }
      const gmap = {};
      sel.forEach((e) => add.push({ ...CC.translate(freshCopy(e, gmap, nm), x - b.x0, y - b.y0), bed }));
    });
    void gmapFirst;
    return { job: { ...out, entities: out.entities.concat(add) }, placed: placed.length, sel: ids.concat(add.map((e) => e.id)) };
  };
  // Fill by nesting: the copies are packed with CC.nestRects (turned 90° where
  // that fits more, opts.rotate) instead of a straight grid. count null = as
  // many as fit on one area; with opts.beds a count may add plotter beds.
  // Returns { job, placed, sel, areas } (with opts.dry, just { placed, areas }).
  ops.fillNest = (job, ids, area, count, opts) => {
    const sel = ops.selected(job, ids), b = CC.boxOf(sel);
    const w = CC.boxW(b), hh = CC.boxH(b);
    const sp = Math.max(0, Number(opts.spacing) || 0), m = Math.max(0, Number(opts.margin) || 0);
    const inner = { w: area.w - 2 * m, h: area.h - 2 * m };
    if (!(w > 0 || hh > 0) || inner.w <= 0 || inner.h <= 0) return { placed: 0, areas: 0, job, sel: ids };
    // as many as fit: no more than the area could hold
    const cap = Math.max(1, Math.floor(((inner.w + sp) * (inner.h + sp)) / ((w + sp) * (hh + sp))));
    const n = count === null ? cap : count;
    const r = CC.nestRects(Array.from({ length: n }, (_, i) => ({ id: i, w, h: hh })), inner, { spacing: sp, rotate: opts.rotate, maxAreas: opts.beds && count !== null ? Infinity : 1 });
    if (opts.dry) return { placed: r.placed.length, areas: r.areas };
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const put = (ents, p) => {
      const es = p.rot ? ents.map((e) => CC.rotateAbout(e, p.rot, cx, cy)) : ents;
      const nb = CC.boxOf(es);
      return es.map((e) => ({ ...CC.translate(e, area.x + m + p.x - nb.x0, area.y + m + p.y - nb.y0), bed: opts.beds ? p.area : area.bed || 0 }));
    };
    const placed = r.placed.slice().sort((a, c) => a.id - c.id);
    if (!placed.length) return { placed: 0, areas: 0, job, sel: ids };
    // the first copy is the original, moved into place
    const first = new Map(put(sel, placed[0]).map((e) => [e.id, e]));
    const nm = ops.copyNamer(job.entities), add = [];
    placed.slice(1).forEach((p) => { const gmap = {}; add.push(...put(sel.map((e) => freshCopy(e, gmap, nm)), p)); });
    return {
      job: { ...job, beds: opts.beds ? Math.max(job.beds || 1, r.areas) : job.beds, entities: job.entities.map((e) => first.get(e.id) || e).concat(add) },
      placed: placed.length, areas: r.areas, sel: ids.concat(add.map((e) => e.id))
    };
  };
  // Where a w × h drawing fits in an area without overlapping the occupied
  // boxes (kept `gap` apart): the topmost, then leftmost, free spot. The
  // candidates are the area's corner and the spots right of and below each
  // occupied box. Returns [x, y], or null when it doesn't fit.
  ops.freeSpot = (occupied, w, h, area, gap) => {
    const xs = [area.x].concat(occupied.map((b) => b.x1 + gap));
    const ys = [area.y].concat(occupied.map((b) => b.y1 + gap));
    const cands = [];
    for (const y of ys) for (const x of xs) if (x >= area.x - 1e-6 && y >= area.y - 1e-6) cands.push([x, y]);
    cands.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [x, y] of cands) {
      if (x + w > area.x + area.w + 1e-6 || y + h > area.y + area.h + 1e-6) continue;
      if (occupied.some((b) => x < b.x1 + gap && b.x0 < x + w + gap && y < b.y1 + gap && b.y0 < y + h + gap)) continue;
      return [x, y];
    }
    return null;
  };

  // Nesting: pack whole parts (a group counts as one part) into an area with
  // CC.nestRects, turning parts 90° where that packs better (opts.rotate).
  //   opts: { area: { x, y, w, h }, spacing, margin, rotate, beds }
  //   beds: true adds plotter beds as needed; otherwise one area, and parts that
  //   don't fit stay where they are.
  // Returns { job, sel, nested, unplaced, areas, util }.
  ops.nest = (job, ids, opts) => {
    const sel = ops.editable(job, ids.length ? ids : job.entities.filter((e) => !e.hidden).map((e) => e.id));
    const units = new Map();
    sel.forEach((e) => { const k = e.group || e.id; if (!units.has(k)) units.set(k, []); units.get(k).push(e); });
    const list = [...units.entries()].map(([k, l]) => ({ id: k, l, b: CC.boxOf(l) }));
    const m = Math.max(0, Number(opts.margin) || 0);
    const area = { w: opts.area.w - 2 * m, h: opts.area.h - 2 * m };
    const r = CC.nestRects(list.map((u) => ({ id: u.id, w: CC.boxW(u.b), h: CC.boxH(u.b) })), area, { spacing: opts.spacing, rotate: opts.rotate, maxAreas: opts.beds ? Infinity : 1 });
    const byId = new Map(list.map((u) => [u.id, u]));
    const out = new Map();
    for (const p of r.placed) {
      const u = byId.get(p.id);
      const cx = (u.b.x0 + u.b.x1) / 2, cy = (u.b.y0 + u.b.y1) / 2;
      let ents = p.rot ? u.l.map((e) => CC.rotateAbout(e, p.rot, cx, cy)) : u.l;
      const nb = CC.boxOf(ents);
      const dx = opts.area.x + m + p.x - nb.x0, dy = opts.area.y + m + p.y - nb.y0;
      ents.forEach((e) => out.set(e.id, { ...CC.translate(e, dx, dy), bed: opts.beds ? p.area : e.bed || 0 }));
    }
    const nested = sel.filter((e) => out.has(e.id)).map((e) => e.id);
    return {
      job: { ...job, beds: opts.beds ? Math.max(job.beds || 1, r.areas) : job.beds, entities: job.entities.map((e) => out.get(e.id) || e) },
      sel: nested, nested: r.placed.length, unplaced: r.unplaced.length, areas: r.areas, util: r.util
    };
  };

  // Text → outlined paths with the bundled IBM Plex Sans.
  let fontP = null;
  function loadFont() {
    if (!fontP) {
      fontP = fetch('../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff')
        .then((r) => r.arrayBuffer())
        .then((buf) => window.opentype.parse(buf));
    }
    return fontP;
  }
  async function textEntity(text, sizeMm, x, y, aci) {
    const font = await loadFont();
    const path = font.getPath(text, x, y + sizeMm * 0.8, sizeMm * 1.35);
    const polys = [];
    let cur = null, cx = 0, cy = 0;
    const N = 8;
    for (const c of path.commands) {
      if (c.type === 'M') { if (cur && cur.length > 1) polys.push(cur); cur = [[c.x, c.y]]; cx = c.x; cy = c.y; }
      else if (c.type === 'L') { cur.push([c.x, c.y]); cx = c.x; cy = c.y; }
      else if (c.type === 'Q') {
        for (let i = 1; i <= N; i++) { const t = i / N, u = 1 - t; cur.push([u * u * cx + 2 * u * t * c.x1 + t * t * c.x, u * u * cy + 2 * u * t * c.y1 + t * t * c.y]); }
        cx = c.x; cy = c.y;
      } else if (c.type === 'C') {
        for (let i = 1; i <= N; i++) { const t = i / N, u = 1 - t; cur.push([u * u * u * cx + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * cy + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y]); }
        cx = c.x; cy = c.y;
      } else if (c.type === 'Z') { if (cur && cur.length > 2) polys.push(cur); cur = null; }
    }
    if (cur && cur.length > 1) polys.push(cur);
    if (!polys.length) throw new Error('Nothing to draw for that text');
    return { id: CC.uid('e'), name: '“' + text.slice(0, 24) + '”', type: 'Text', text, aci: aci || 7, paths: polys.map((p) => ({ p: CC.cleanPath(p, true), c: true })) };
  }

  // ------------------------------------------------------------ job canvas
  const dCache = new WeakMap();
  function entityD(e) {
    let d = dCache.get(e);
    if (d === undefined) {
      d = e.paths.map((path) => {
        const p = path.p;
        if (!p.length) return '';
        let s = 'M' + p[0][0].toFixed(3) + ' ' + p[0][1].toFixed(3);
        for (let i = 1; i < p.length; i++) s += 'L' + p[i][0].toFixed(3) + ' ' + p[i][1].toFixed(3);
        return s + (path.c ? 'Z' : '');
      }).join('');
      dCache.set(e, d);
    }
    return d;
  }
  const PX_PER_MM = 96 / 25.4;

  class JobCanvas extends window.React.Component {
    constructor(props) {
      super(props);
      this.state = { view: null, drag: null, w: 0, h: 0 };
      this.root = window.React.createRef();
      this.space = false;
    }
    componentDidMount() {
      const el = this.root.current;
      this.ro = new ResizeObserver(() => {
        const r = el.getBoundingClientRect();
        const first = !this.state.view;
        this.setState({ w: r.width, h: r.height }, () => { if (first) this.fit(); });
      });
      this.ro.observe(el);
      this.onWheel = (e) => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        if (e.shiftKey && !e.ctrlKey) return this.pan(-e.deltaY, 0);
        this.zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      };
      el.addEventListener('wheel', this.onWheel, { passive: false });
      this.onKeyDown = (e) => { if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) { this.space = true; } };
      this.onKeyUp = (e) => { if (e.code === 'Space') this.space = false; };
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      if (this.props.canvasRef) this.props.canvasRef(this);
    }
    componentWillUnmount() {
      this.ro.disconnect();
      this.root.current.removeEventListener('wheel', this.onWheel);
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      if (this.props.canvasRef) this.props.canvasRef(null);
    }
    componentDidUpdate(prev) {
      const pm = prev.machine || {}, m = this.props.machine || {};
      const beds = (p) => (p.machine && p.machine.type === 'plotter' && p.job ? CC.bedCount(p.job) : 1);
      if (pm.id !== m.id || beds(prev) !== beds(this.props)) this.fit();
    }
    bed() { return CC.bedOf(this.props.machine); }
    isPlot() { return this.props.machine && this.props.machine.type === 'plotter'; }
    nBeds() {
      if (!this.isPlot()) return 1;
      return CC.bedCount(this.props.job);
    }
    // whole 100 mm so every bed lines up with the same snapping grid
    gap() { return Math.max(100, Math.ceil((this.bed()[0] * 0.06) / 100) * 100); }
    bedX(k) { return k * (this.bed()[0] + this.gap()); }
    world() {
      const [bw, bh] = this.bed();
      const n = this.nBeds();
      return { w: n * bw + (n - 1) * this.gap(), h: bh };
    }
    fit() {
      const { w, h } = this.state;
      if (!w || !h) return;
      const W = this.world();
      const s = Math.min((w - 60) / W.w, (h - 70) / W.h);
      const view = { s, tx: (w - W.w * s) / 2, ty: (h - W.h * s) / 2 + 10 };
      this.setState({ view });
      this.report(view);
    }
    report(view) {
      if (this.props.onView) this.props.onView({ zoom: Math.round((view.s / PX_PER_MM) * 100) });
    }
    zoomAt(f, x, y) {
      const v = this.state.view;
      if (!v) return;
      const s = Math.max(0.02, Math.min(200, v.s * f));
      const k = s / v.s;
      const view = { s, tx: x - (x - v.tx) * k, ty: y - (y - v.ty) * k };
      this.setState({ view });
      this.report(view);
    }
    zoomBy(f) { this.zoomAt(f, this.state.w / 2, this.state.h / 2); }
    zoomActual() { this.zoomBy(PX_PER_MM / this.state.view.s); }
    pan(dx, dy) {
      const v = this.state.view;
      this.setState({ view: { ...v, tx: v.tx + dx, ty: v.ty + dy } });
    }
    // screen → world mm; also which bed (plotter) and bed-local coordinates
    toWorld(cx, cy) {
      const r = this.root.current.getBoundingClientRect();
      const v = this.state.view;
      const x = (cx - r.left - v.tx) / v.s, y = (cy - r.top - v.ty) / v.s;
      let bed = 0;
      if (this.isPlot()) {
        const step = this.bed()[0] + this.gap();
        bed = Math.max(0, Math.min(this.nBeds() - 1, Math.floor((x + this.gap() / 2) / step)));
      }
      return { x, y, bed, lx: x - this.bedX(bed), ly: y };
    }
    entsWorld() {
      return this.props.job.entities.filter((e) => !e.hidden);
    }
    // Objects whose process is hidden (eye icon) or has its output off can't
    // be picked on the canvas.
    pickable() {
      const job = this.props.job;
      const off = ops.offAci(job);
      return job.entities.filter((e) => !e.hidden && !off.has(e.aci));
    }
    // world-space offset of an entity's bed
    off(e) { return this.isPlot() ? this.bedX(e.bed || 0) : 0; }
    hit(wx, wy) {
      const tol = 5 / this.state.view.s;
      const list = this.pickable();
      // printed dots are drawn solid: a click anywhere inside one picks it
      const reg = CC.regKindOf(this.props.job) === 'dot' ? CC.regMarkAci(this.props.job) : new Set();
      let best = null, bd = tol, ba = Infinity;
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        const ox = this.off(e);
        const b = CC.entityBox(e);
        if (wx < b.x0 + ox - tol || wx > b.x1 + ox + tol || wy < b.y0 - tol || wy > b.y1 + tol) continue;
        const solid = reg.has(e.aci) && e.paths.some((q) => q.c && CC.pointInPoly(wx - ox, wy, q.p));
        const d = solid ? 0 : CC.distToEntity(e, wx - ox, wy);
        const a = CC.boxW(b) * CC.boxH(b);
        // on a tie (a mark sitting exactly in a ring's hole) the smaller object wins
        if (d < bd - 1e-9 || (d <= bd + 1e-9 && a < ba)) { bd = d; ba = a; best = e; }
      }
      return best;
    }
    selBoxWorld() {
      const sel = ops.selected(this.props.job, this.props.sel || []).filter((e) => !e.hidden);
      if (!sel.length) return null;
      const b = CC.EMPTY_BOX();
      sel.forEach((e) => { const eb = CC.entityBox(e); const ox = this.off(e); CC.growBox(b, eb.x0 + ox, eb.y0); CC.growBox(b, eb.x1 + ox, eb.y1); });
      return b;
    }
    // Grid spacing in mm: the finest of 1/2/5/10… that is at least 8 px on screen.
    // The canvas draws this grid, and snapping uses the same lines.
    gridStep() {
      const s = this.state.view ? this.state.view.s : 1;
      return [1, 2, 5, 10, 20, 50, 100, 200].find((g) => g * s >= 8) || 500;
    }
    // Nearest point on an object outline within a few pixels: corners/vertices
    // first, then anywhere along an edge. Returns { x, y, kind } in world mm.
    snapToContour(wx, wy) {
      const v = this.state.view;
      const tol = 9 / v.s;
      let best = null, bd = tol;
      for (const e of this.entsWorld()) {
        const ox = this.off(e);
        const b = CC.entityBox(e);
        if (wx < b.x0 + ox - tol || wx > b.x1 + ox + tol || wy < b.y0 - tol || wy > b.y1 + tol) continue;
        for (const path of e.paths) {
          const p = path.p;
          for (let i = 0; i < p.length; i++) {
            const d = Math.hypot(p[i][0] + ox - wx, p[i][1] - wy);
            if (d < bd) { bd = d; best = { x: p[i][0] + ox, y: p[i][1], kind: 'vertex' }; }
          }
        }
      }
      // vertices win; otherwise the nearest point along an edge
      if (best) return best;
      bd = tol * 0.8;
      for (const e of this.entsWorld()) {
        const ox = this.off(e);
        const b = CC.entityBox(e);
        if (wx < b.x0 + ox - tol || wx > b.x1 + ox + tol || wy < b.y0 - tol || wy > b.y1 + tol) continue;
        for (const path of e.paths) {
          const p = path.p, n = p.length, m = path.c ? n : n - 1;
          for (let i = 0; i < m; i++) {
            const ax = p[i][0] + ox, ay = p[i][1], bx = p[(i + 1) % n][0] + ox, by = p[(i + 1) % n][1];
            const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
            const t = L ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / L)) : 0;
            const qx = ax + t * dx, qy = ay + t * dy;
            const d = Math.hypot(qx - wx, qy - wy);
            if (d < bd) { bd = d; best = { x: qx, y: qy, kind: 'edge' }; }
          }
        }
      }
      return best;
    }
    // Where a drawing/measuring point lands: on an outline (measure and line
    // tools), else on the grid when grid snap is on.
    snapPoint(w, tool) {
      if (tool === 'measure' || tool === 'line') {
        const c = this.snapToContour(w.x, w.y);
        if (c) return { ...w, x: c.x, y: c.y, snap: c.kind };
      }
      if ((this.props.snap || {}).grid) {
        const g = this.gridStep();
        const ox = this.bedX(w.bed || 0);
        return { ...w, x: Math.round((w.x - ox) / g) * g + ox, y: Math.round(w.y / g) * g, snap: 'grid' };
      }
      return w;
    }
    // Snap a moving box: other objects' edges/centres, bed or sheet centre, else the grid.
    snapDelta(b, dx, dy) {
      const sn = this.props.snap || {};
      const tol = 5 / this.state.view.s;
      let sx = dx, sy = dy, gx = null, gy = null;
      const xs = [], ys = [];
      if (sn.objects) {
        const selSet = new Set(this.props.sel || []);
        for (const e of this.entsWorld()) {
          if (selSet.has(e.id)) continue;
          const eb = CC.entityBox(e), ox = this.off(e);
          xs.push(eb.x0 + ox, eb.x1 + ox, (eb.x0 + eb.x1) / 2 + ox);
          ys.push(eb.y0, eb.y1, (eb.y0 + eb.y1) / 2);
        }
      }
      if (sn.centre) {
        const [bw, bh] = this.bed();
        const sh = this.props.job.sheet;
        const area = !this.isPlot() && sh && sh.on ? sh : { x: 0, y: 0, w: bw, h: bh };
        xs.push(area.x + area.w / 2); ys.push(area.y + area.h / 2);
      }
      const cand = (vals, edges, d) => {
        let best = null;
        for (const v of vals) for (const e of edges) {
          const want = v - e;
          if (Math.abs(want - d) <= tol && (best === null || Math.abs(want - d) < Math.abs(best.d - d))) best = { d: want, at: v };
        }
        return best;
      };
      const bx = cand(xs, [b.x0, b.x1, (b.x0 + b.x1) / 2], dx);
      const by = cand(ys, [b.y0, b.y1, (b.y0 + b.y1) / 2], dy);
      // grid: the selection's top-left corner lands on a grid line you can see.
      // When an object edge is also in range, whichever is closer wins.
      const g = this.gridStep();
      const gdx = Math.round((b.x0 + dx) / g) * g - b.x0, gdy = Math.round((b.y0 + dy) / g) * g - b.y0;
      const useObjX = bx && (!sn.grid || Math.abs(bx.d - dx) < Math.abs(gdx - dx));
      const useObjY = by && (!sn.grid || Math.abs(by.d - dy) < Math.abs(gdy - dy));
      if (useObjX) { sx = bx.d; gx = bx.at; } else if (sn.grid) sx = gdx;
      if (useObjY) { sy = by.d; gy = by.at; } else if (sn.grid) sy = gdy;
      return { dx: sx, dy: sy, gx, gy };
    }
    cursorText(w) {
      const el = document.getElementById('lrc-cursor');
      if (!el) return;
      el.textContent = (this.isPlot() ? 'Bed ' + (w.bed + 1) + '  ' : '') + 'X ' + w.lx.toFixed(2) + '  Y ' + w.ly.toFixed(2) + ' mm';
    }
    handleAt(cx, cy) {
      const b = this.selBoxWorld();
      if (!b || this.props.tool !== 'select') return null;
      const v = this.state.view;
      const r = this.root.current.getBoundingClientRect();
      const px = cx - r.left, py = cy - r.top;
      const pad = 8 / v.s;
      const corners = { tl: [b.x0 - pad, b.y0 - pad], tr: [b.x1 + pad, b.y0 - pad], bl: [b.x0 - pad, b.y1 + pad], br: [b.x1 + pad, b.y1 + pad] };
      for (const [k, [x, y]] of Object.entries(corners)) {
        if (Math.abs(v.tx + x * v.s - px) <= 7 && Math.abs(v.ty + y * v.s - py) <= 7) return k;
      }
      return null;
    }
    // the part-edge corner (an L on the bed) at a world point, or null
    cornerAt(w) {
      const p = this.props;
      if (!p.onCornerMove || !p.corners || !this.state.view) return null;
      const tol = 8 / this.state.view.s, L = 12;
      const segDist = (ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy; const t = l2 ? Math.max(0, Math.min(1, ((w.x - ax) * dx + (w.y - ay) * dy) / l2)) : 0; return Math.hypot(w.x - ax - t * dx, w.y - ay - t * dy); };
      let best = null, bd = tol;
      for (const c of p.corners) {
        const d = Math.min(segDist(c.x, c.y, c.x + c.toward[0] * L, c.y), segDist(c.x, c.y, c.x, c.y + c.toward[1] * L));
        if (d <= bd) { bd = d; best = c; }
      }
      return best;
    }
    onDown = (e) => {
      if (!this.state.view) return;
      const el = this.root.current;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* capture unsupported */ }
      const w = this.toWorld(e.clientX, e.clientY);
      const p = this.props;
      if (e.button === 2) {
        // right button: a click opens the menu, a drag pans
        this.drag = { kind: 'rclick', sx: e.clientX, sy: e.clientY, v: this.state.view, w };
        return;
      }
      if (e.button === 1 || this.space || p.tool === 'pan') {
        this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, v: this.state.view };
        return;
      }
      if (this.state.measure) this.setState({ measure: null });
      if (e.button !== 0) return;
      const tool = p.tool || 'select';
      if (tool === 'select') {
        // part-edge corners: drag one to another box corner
        const ck = this.cornerAt(w);
        if (ck) { this.drag = { kind: 'corner', slot: ck.slot, w0: w }; return; }
        const hk = this.handleAt(e.clientX, e.clientY);
        if (hk) {
          const b = this.selBoxWorld();
          const anchor = { tl: [b.x1, b.y1], tr: [b.x0, b.y1], bl: [b.x1, b.y0], br: [b.x0, b.y0] }[hk];
          this.drag = { kind: 'scale', anchor, b, w0: w, k: 1 };
          return;
        }
        const ent = this.hit(w.x, w.y);
        if (ent) {
          let sel = p.sel || [];
          const ids = ops.expand(p.job, [ent.id]);
          if (e.shiftKey) sel = sel.includes(ent.id) ? sel.filter((id) => !ids.includes(id)) : sel.concat(ids);
          else if (!sel.includes(ent.id)) sel = ids;
          p.onSelect(sel);
          if (!e.shiftKey) this.drag = { kind: 'move', w0: w, sel, b: null, dup: e.altKey };
          return;
        }
        // drag the sheet by its border (laser)
        const sh = p.job.sheet;
        if (!this.isPlot() && sh && sh.on) {
          const tol = 6 / this.state.view.s;
          const inX = w.x > sh.x - tol && w.x < sh.x + sh.w + tol, inY = w.y > sh.y - tol && w.y < sh.y + sh.h + tol;
          const nearEdge = inX && inY && (Math.abs(w.x - sh.x) < tol || Math.abs(w.x - sh.x - sh.w) < tol || Math.abs(w.y - sh.y) < tol || Math.abs(w.y - sh.y - sh.h) < tol);
          if (nearEdge) { this.drag = { kind: 'sheet', w0: w, s0: { ...sh } }; return; }
        }
        if (!e.shiftKey && (p.sel || []).length) p.onSelect([]);
        this.drag = { kind: 'band', w0: w, add: e.shiftKey ? (p.sel || []) : [] };
        return;
      }
      this.drag = { kind: 'draw', tool, w0: this.snapPoint(w, tool) };
    };
    onMove = (e) => {
      if (!this.state.view) return;
      const w = this.toWorld(e.clientX, e.clientY);
      this.cursorText(w);
      const d = this.drag;
      if (!d) {
        const hk = this.handleAt(e.clientX, e.clientY);
        const c = !hk && (!this.props.tool || this.props.tool === 'select') && this.cornerAt(w) ? 'grab' : hk ? (hk === 'tl' || hk === 'br' ? 'nwse-resize' : 'nesw-resize') : (this.space ? 'grab' : (this.props.tool && this.props.tool !== 'select' ? 'crosshair' : 'default'));
        if (this.root.current.style.cursor !== c) this.root.current.style.cursor = c;
        // show where a measuring/drawing click would snap to
        const tool = this.props.tool;
        if (tool === 'measure' || tool === 'line') {
          const sp = this.snapPoint(w, tool);
          const hover = sp.snap && sp.snap !== 'grid' ? { x: sp.x, y: sp.y, kind: sp.snap } : null;
          const cur = this.state.hover;
          if ((hover && (!cur || cur.x !== hover.x || cur.y !== hover.y)) || (!hover && cur)) this.setState({ hover });
        } else if (this.state.hover) this.setState({ hover: null });
        return;
      }
      if (d.kind === 'corner') {
        d.moved = true;
        const snap = this.props.cornerSnap ? this.props.cornerSnap(w.x, w.y, d.slot) : null;
        this.setState({ drag: { kind: 'corner', slot: d.slot, x: w.x, y: w.y, snap } });
        return;
      }
      if (d.kind === 'rclick') {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4) this.drag = { kind: 'pan', sx: d.sx, sy: d.sy, v: d.v };
        return;
      }
      if (d.kind === 'pan') {
        this.setState({ view: { ...d.v, tx: d.v.tx + e.clientX - d.sx, ty: d.v.ty + e.clientY - d.sy } });
        // the left button pressed while panning: click to select (Shift adds), as usual
        const left = !!(e.buttons & 1);
        if (left && !d.left && (!this.props.tool || this.props.tool === 'select')) {
          const p = this.props, ent = this.hit(w.x, w.y);
          let sel = p.sel || [];
          if (ent) {
            const ids = ops.expand(p.job, [ent.id]);
            sel = e.shiftKey ? (sel.includes(ent.id) ? sel.filter((id) => !ids.includes(id)) : sel.concat(ids)) : ids;
          } else if (!e.shiftKey) sel = [];
          p.onSelect(sel);
        }
        d.left = left;
        return;
      }
      // the middle button held while dragging with the left: the view pans as well
      if ((e.buttons & 4) && d.kind !== 'rclick') {
        const v = this.state.view;
        this.setState({ view: { ...v, tx: v.tx + e.movementX, ty: v.ty + e.movementY } });
      }
      if (d.kind === 'move') {
        if (!d.b) d.b = this.selBoxWorld();
        if (!d.b) return;
        let dx = w.x - d.w0.x, dy = w.y - d.w0.y;
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        const s = this.snapDelta(d.b, dx, dy);
        d.dx = s.dx; d.dy = s.dy;
        this.setState({ drag: { kind: 'move', dx: s.dx, dy: s.dy, gx: s.gx, gy: s.gy } });
        return;
      }
      if (d.kind === 'scale') {
        const [ax, ay] = d.anchor;
        const w0 = d.b.x1 - d.b.x0 || 1, h0 = d.b.y1 - d.b.y0 || 1;
        const kx = Math.abs(w.x - ax) / w0, ky = Math.abs(w.y - ay) / h0;
        const k = Math.max(0.01, e.shiftKey ? kx : Math.max(kx, ky));
        d.kx = e.shiftKey ? kx : k; d.ky = e.shiftKey ? ky : k;
        this.setState({ drag: { kind: 'scale', ax, ay, kx: d.kx, ky: d.ky } });
        return;
      }
      if (d.kind === 'sheet') {
        const [bw, bh] = this.bed();
        const x = Math.round(Math.max(0, Math.min(bw - d.s0.w, d.s0.x + w.x - d.w0.x)));
        const y = Math.round(Math.max(0, Math.min(bh - d.s0.h, d.s0.y + w.y - d.w0.y)));
        d.to = { x, y };
        this.setState({ drag: { kind: 'sheet', x, y } });
        return;
      }
      if (d.kind === 'band' || d.kind === 'draw') {
        const sp = d.kind === 'draw' ? this.snapPoint(w, d.tool) : w;
        d.w1 = sp;
        const hover = sp.snap && sp.snap !== 'grid' ? { x: sp.x, y: sp.y, kind: sp.snap } : null;
        this.setState({ hover, drag: { kind: d.kind, tool: d.tool, x0: d.w0.x, y0: d.w0.y, x1: sp.x, y1: sp.y, shift: e.shiftKey } });
      }
    };
    onUp = (e) => {
      const d = this.drag;
      this.drag = null;
      try { this.root.current.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
      const p = this.props;
      if (!d) return;
      this.setState({ drag: null });
      if (d.kind === 'corner') {
        if (d.moved && p.onCornerMove) { const w = this.toWorld(e.clientX, e.clientY); p.onCornerMove(d.slot, w.x, w.y); }
        return;
      }
      if (d.kind === 'rclick') {
        // select what was clicked (unless it is already part of the selection), then open the menu
        const ent = this.hit(d.w.x, d.w.y);
        let sel = p.sel || [];
        if (ent && !sel.includes(ent.id)) { sel = ops.expand(p.job, [ent.id]); p.onSelect(sel); }
        if (p.onContext) p.onContext(e.clientX, e.clientY, sel, d.w);
        return;
      }
      if (d.kind === 'move' && d.dx !== undefined && (Math.abs(d.dx) > 1e-6 || Math.abs(d.dy) > 1e-6)) {
        let job = p.job, sel = d.sel;
        if (d.dup) { const r = ops.duplicate(job, sel, 0, 0); job = r.job; sel = r.sel; }
        job = ops.translate(job, sel, d.dx, d.dy);
        if (this.isPlot()) {
          // dropped onto another bed?
          const b = this.selBoxWorld();
          const step = this.bed()[0] + this.gap();
          const cx = (b.x0 + b.x1) / 2 + d.dx;
          const bed = Math.max(0, Math.min(this.nBeds() - 1, Math.floor((cx + this.gap() / 2) / step)));
          const ents = ops.selected(job, sel);
          if (ents.length && ents.some((x) => (x.bed || 0) !== bed)) {
            const set = new Set(sel);
            job = { ...job, entities: job.entities.map((x) => (set.has(x.id) ? { ...CC.translate(x, this.bedX(x.bed || 0) - this.bedX(bed), 0), bed } : x)) };
          }
        }
        p.onCommit(job, { record: true }, sel);
      } else if (d.kind === 'scale' && d.kx) {
        const ax = d.anchor[0], ay = d.anchor[1];
        const sel = ops.selected(p.job, p.sel).filter((x) => !x.locked);
        const set = new Set(sel.map((x) => x.id));
        const job = { ...p.job, entities: p.job.entities.map((x) => (set.has(x.id) ? CC.scaleAbout(x, d.kx, d.ky, ax - this.off(x), ay) : x)) };
        p.onCommit(job, { record: true });
      } else if (d.kind === 'sheet' && d.to) {
        p.onCommit({ ...p.job, sheet: { ...p.job.sheet, ...d.to } }, { record: true });
      } else if (d.kind === 'band' && d.w1) {
        const x0 = Math.min(d.w0.x, d.w1.x), x1 = Math.max(d.w0.x, d.w1.x), y0 = Math.min(d.w0.y, d.w1.y), y1 = Math.max(d.w0.y, d.w1.y);
        const ids = this.pickable().filter((x) => {
          const b = CC.entityBox(x), ox = this.off(x);
          return b.x0 + ox >= x0 && b.x1 + ox <= x1 && b.y0 >= y0 && b.y1 <= y1;
        }).map((x) => x.id);
        p.onSelect(ops.expand(p.job, [...new Set(d.add.concat(ids))]));
      } else if (d.kind === 'draw') {
        this.finishDraw(d, e);
      }
    };
    finishDraw(d) {
      const p = this.props;
      const a = d.w0, b = d.w1 || d.w0;
      const bed = this.isPlot() ? a.bed : 0;
      const ox = this.bedX(bed);
      const x0 = Math.min(a.x, b.x) - ox, y0 = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), hh = Math.abs(b.y - a.y);
      const aci = p.drawAci || 7;
      let ent = null;
      if (d.tool === 'measure') {
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 1e-6) return;
        // keep the measurement on screen until the next click
        this.setState({ measure: { x0: a.x, y0: a.y, x1: b.x, y1: b.y } });
        toast('Distance ' + len.toFixed(2) + ' mm · ΔX ' + Math.abs(b.x - a.x).toFixed(2) + ' · ΔY ' + Math.abs(b.y - a.y).toFixed(2) + ' · ' + ((Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI).toFixed(1) + '°', { ms: 6000 });
        return;
      }
      if (d.tool === 'text') {
        if (p.onText) p.onText(a.lx, a.ly, bed);
        return;
      }
      if (w < 0.5 && hh < 0.5) return;
      if (d.tool === 'line') ent = { name: 'Line', type: 'Line', paths: [{ p: [[a.x - ox, a.y], [b.x - ox, b.y]], c: false }], size: [w, hh] };
      if (d.tool === 'rect') ent = { name: 'Rectangle', type: 'Rectangle', paths: [{ p: CC.shapes.rect(x0, y0, w, d.shift ? w : hh, 0), c: true }] };
      if (d.tool === 'ellipse') ent = { name: 'Ellipse', type: 'Ellipse', paths: [{ p: CC.shapes.ellipse(x0 + w / 2, y0 + (d.shift ? w : hh) / 2, w / 2, (d.shift ? w : hh) / 2), c: true }] };
      if (d.tool === 'polygon') ent = { name: 'Polygon', type: 'Polygon', paths: [{ p: CC.shapes.polygon(a.x - ox, a.y, Math.hypot(w, hh), p.polySides || 6), c: true }] };
      if (!ent) return;
      ent = { ...ent, id: CC.uid('e'), aci, bed };
      p.onCommit({ ...p.job, entities: p.job.entities.concat(ent) }, { record: true }, [ent.id]);
    }

    // selection/origin colour on the bed: ink (black on a light bed, white on a dark one), never
    // red, which is ACI 1. It's a CSS var, so it goes in style, not an SVG presentation attribute.
    accent() { return 'var(--ink)'; }
    renderBed(k) {
      const [bw, bh] = this.bed();
      const x = this.bedX(k);
      const v = this.state.view;
      const kids = [];
      kids.push(h('rect', { key: 'b', x, y: 0, width: bw, height: bh, strokeWidth: 1, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--bed)', stroke: 'var(--bed-line)' } }));
      kids.push(h('rect', { key: 'g', x, y: 0, width: bw, height: bh, fill: 'url(#lrc-grid-minor)' }));
      kids.push(h('rect', { key: 'gm', x, y: 0, width: bw, height: bh, fill: 'url(#lrc-grid-major)' }));
      const sh = this.props.job.sheet;
      if (sh && sh.on) {
        const dsh = this.state.drag && this.state.drag.kind === 'sheet' ? this.state.drag : null;
        kids.push(h('rect', { key: 's', x: x + (dsh ? dsh.x : sh.x), y: dsh ? dsh.y : sh.y, width: sh.w, height: sh.h, strokeWidth: 1.2, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--sheet)', stroke: 'var(--sheet-line)', filter: 'drop-shadow(0 2px 4px rgba(21,24,30,0.10))' } }));
      }
      // camera machine: the strips where registration marks can't go (outside
      // the machine's markArea, props.reach from CC.camReach), tinted with a
      // dashed edge and labelled; cutting isn't limited there. Fainter while
      // registration marks are off (props.reachOn).
      const R = this.props.reach;
      if (R) {
        const K = R.keep, on = !!this.props.reachOn;
        const tip = 'Registration marks can\'t go here: the camera can\'t read them (cutting isn\'t limited)';
        const bands = [[0, 0, K.x0, bh], [K.x1, 0, bw - K.x1, bh], [K.x0, 0, K.x1 - K.x0, K.y0], [K.x0, K.y1, K.x1 - K.x0, bh - K.y1]].filter((b) => b[2] > 0.01 && b[3] > 0.01);
        bands.forEach(([bx, by, w, hh], i) => kids.push(h('rect', { key: 'rb' + i, x: x + bx, y: by, width: w, height: hh, style: { fill: 'var(--warn-soft)', opacity: on ? 0.75 : 0.4 } }, h('title', null, tip))));
        kids.push(h('rect', { key: 'rk', x: x + K.x0, y: K.y0, width: K.x1 - K.x0, height: K.y1 - K.y0, fill: 'none', strokeWidth: 1, strokeDasharray: '5 4', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--warn)', opacity: on ? 1 : 0.5, pointerEvents: 'none' } }));
      }
      if (this.isPlot()) {
        const now = k === 0;
        // drawn on the viewport, outside the bed, so it follows the theme
        kids.push(h('text', { key: 'l', x, y: -8 / v.s, fontSize: 13 / v.s, fontWeight: 600, style: { fill: now ? 'var(--accent-fg)' : 'var(--text)' }, fontFamily: 'IBM Plex Sans, sans-serif' }, 'Bed ' + (k + 1) + (now ? ' · on the table now' : ' · after feed ' + k)));
      }
      // the machine's origin corner (Machine setup → Origin)
      const o = CC.originOf(this.props.machine);
      kids.push(h('circle', { key: 'o', cx: x + (o.includes('r') ? bw : 0), cy: o.includes('b') ? bh : 0, r: 5 / v.s, strokeWidth: 2, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--bed)', stroke: this.accent() } }, h('title', null, 'Machine origin')));
      return h('g', { key: 'bed' + k }, kids);
    }
    // Screen-space rulers along the top and left, labelled in bed millimetres.
    renderRulers() {
      const v = this.state.view;
      const { w, h: H } = this.state;
      const R = 22;
      const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
      const major = steps.find((s) => s * v.s >= 64) || 5000;
      const minor = major / (String(major)[0] === '2' ? 4 : 5);
      const out = [];
      // rulers are app chrome: theme colours (as style, so var() resolves)
      const tick = (key, x1, y1, x2, y2) => out.push(h('line', { key, x1, y1, x2, y2, style: { stroke: 'var(--line-hover)' }, strokeWidth: 1 }));
      const label = (key, x, y, t, vert) => out.push(h('text', { key, x, y, fontSize: 10.5, style: { fill: 'var(--text-3)' }, fontFamily: 'IBM Plex Mono, monospace', transform: vert ? 'rotate(-90 ' + x + ' ' + y + ')' : undefined }, t));
      out.push(h('rect', { key: 'rt', x: 0, y: 0, width: w, height: R, style: { fill: 'var(--surface)' } }));
      out.push(h('rect', { key: 'rl', x: 0, y: 0, width: R, height: H, style: { fill: 'var(--surface)' } }));
      out.push(h('line', { key: 'rtb', x1: 0, y1: R - 0.5, x2: w, y2: R - 0.5, style: { stroke: 'var(--line)' } }));
      out.push(h('line', { key: 'rlb', x1: R - 0.5, y1: 0, x2: R - 0.5, y2: H, style: { stroke: 'var(--line)' } }));
      const bw = this.bed()[0], step = bw + this.gap();
      const xw0 = (R - v.tx) / v.s, xw1 = (w - v.tx) / v.s;
      for (let x = Math.floor(xw0 / minor) * minor; x <= xw1; x += minor) {
        const k = this.isPlot() ? Math.floor(x / step) : 0;
        const local = x - k * step;
        if (this.isPlot() && (local < -1e-6 || local > bw + 1e-6)) continue;
        const sx = v.tx + x * v.s;
        const isMajor = Math.abs(local / major - Math.round(local / major)) < 1e-6;
        tick('tx' + x, sx, isMajor ? 8 : 15, sx, R);
        if (isMajor) label('lx' + x, sx + 3, 10, String(Math.round(local)));
      }
      const yw0 = (R - v.ty) / v.s, yw1 = (H - v.ty) / v.s;
      for (let y = Math.floor(yw0 / minor) * minor; y <= yw1; y += minor) {
        const sy = v.ty + y * v.s;
        const isMajor = Math.abs(y / major - Math.round(y / major)) < 1e-6;
        tick('ty' + y, isMajor ? 8 : 15, sy, R, sy);
        if (isMajor) label('ly' + y, 11, sy - 3, String(Math.round(y)), true);
      }
      out.push(h('rect', { key: 'rc', x: 0, y: 0, width: R, height: R, style: { fill: 'var(--surface)' } }));
      return h('g', { key: 'rulers', pointerEvents: 'none' }, out);
    }
    render() {
      const p = this.props;
      const v = this.state.view;
      const kids = [];
      if (v) {
        const n = this.nBeds();
        for (let k = 0; k < n; k++) kids.push(this.renderBed(k));
        const selSet = new Set(p.sel || []);
        const procByAci = new Map();
        p.job.processes.forEach((pr) => (pr.aci || []).forEach((a) => { if (!procByAci.has(a)) procByAci.set(a, pr); }));
        const regAci = CC.regMarkAci(p.job);
        const regKind = CC.regKindOf(p.job);
        const drag = this.state.drag;
        const moving = drag && drag.kind === 'move';
        const scaling = drag && drag.kind === 'scale';
        const normal = [], selected = [], punchD = [];
        // engraving fills even-odd: a shape inside another engraved shape is a
        // hole in it (CC.engraveHoles), so the host is filled with its holes
        // cut out and the hole itself is drawn as an outline
        if (this._holesOf !== p.job.entities || this._holesProcs !== p.job.processes) { this._holesOf = p.job.entities; this._holesProcs = p.job.processes; this._holes = CC.engraveHoles(p.job); }
        const holes = this._holes, hostD = new Map();
        if (holes.size) {
          const byId = new Map(p.job.entities.map((x) => [x.id, x]));
          for (const [inner, host] of holes) hostD.set(host, (hostD.get(host) || '') + entityD(byId.get(inner)));
        }
        for (const e of p.job.entities) {
          if (e.hidden) continue;
          const pr = procByAci.get(e.aci);
          const col = aci.stroke(e.aci);
          const isEng = pr && pr.proc === 'Engrave';
          const isReg = regAci.has(e.aci);
          // printed dots are drawn solid, as the camera sees them; holes and a plate outline aren't
          const regSolid = isReg && regKind === 'dot';
          const dash = pr && pr.dash && !isReg ? (pr.dl * v.s).toFixed(1) + ' ' + (pr.gl * v.s).toFixed(1) : null;
          const isHole = isEng && holes.has(e.id);
          const el = h('path', {
            key: e.id, d: entityD(e) + (isEng && hostD.has(e.id) ? hostD.get(e.id) : ''), transform: this.isPlot() && e.bed ? 'translate(' + this.bedX(e.bed) + ' 0)' : undefined,
            fillOpacity: regSolid ? 1 : isEng ? 0.22 : undefined, fillRule: 'evenodd',
            strokeWidth: selSet.has(e.id) ? 2 : 1.3, strokeDasharray: dash || undefined,
            vectorEffect: 'non-scaling-stroke', opacity: pr && pr.hidden ? 0.2 : !pr || pr.out === false ? 0.35 : e.locked ? 0.7 : 1,
            // colours as CSS so ACI 7 and reg marks follow the theme; reg marks are drawn solid, the way the camera sees them
            style: { fill: regSolid ? 'var(--ink)' : isEng && !isHole && !isReg ? col : 'none', stroke: col }
          });
          (selSet.has(e.id) ? selected : normal).push(el);
          if (pr && CC.isPunch(pr, this.props.machine) && this.isPlot()) {
            const key = pr.mode + '|' + pr.punchSpace + '|' + !!pr.centre;
            let pts = this._punch && this._punch.get(e);
            if (!pts || pts.key !== key) {
              pts = { key, list: e.paths.flatMap((q) => CC.punchPoints(q, pr)) };
              (this._punch || (this._punch = new WeakMap())).set(e, pts);
            }
            punchD.push({ bed: e.bed || 0, list: pts.list, col });
          }
        }
        kids.push(h('g', { key: 'ents' }, normal));
        // punch strikes: a ring at each
        if (punchD.length) {
          const r = 2.6 / v.s;
          punchD.forEach((pd, k) => {
            const ox = this.isPlot() && pd.bed ? this.bedX(pd.bed) : 0;
            const d = pd.list.slice(0, 5000).map(([x, y]) => 'M' + (x + ox - r) + ' ' + y + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 ' + -2 * r + ' 0').join('');
            kids.push(h('path', { key: 'punch' + k, d, strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--bed)', stroke: pd.col }, pointerEvents: 'none' }));
          });
        }
        // plate corners the camera reads (registration marks: Plate corners):
        // an L along the plate's two edges at each corner, 12 mm each way
        if (p.corners && p.corners.length) {
          const L = 12;
          const dc = drag && drag.kind === 'corner' ? drag : null;
          const shown = p.corners.map((c) => (dc && c.slot === dc.slot && dc.snap ? { ...c, x: dc.snap.x, y: dc.snap.y, toward: dc.snap.toward } : c));
          if (dc) kids.push(h('circle', { key: 'corner-ptr', cx: dc.x, cy: dc.y, r: 4 / v.s, strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke', style: { fill: 'none', stroke: 'var(--accent)' }, pointerEvents: 'none' }));
          const d = shown.map((c) => 'M' + (c.x + c.toward[0] * L) + ' ' + c.y + 'L' + c.x + ' ' + c.y + 'L' + c.x + ' ' + (c.y + c.toward[1] * L)).join('');
          kids.push(h('path', { key: 'corners-halo', d, fill: 'none', strokeWidth: 5, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink-halo)' }, pointerEvents: 'none' }));
          kids.push(h('path', { key: 'corners', d, fill: 'none', strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' }, pointerEvents: 'none' }, h('title', null, p.onCornerMove ? 'Corner the camera reads — drag to another corner' : 'Plate corner the camera reads')));
        }
        let selXf;
        if (moving) selXf = 'translate(' + drag.dx + ' ' + drag.dy + ')';
        if (scaling) selXf = 'translate(' + drag.ax + ' ' + drag.ay + ') scale(' + drag.kx + ' ' + drag.ky + ') translate(' + -drag.ax + ' ' + -drag.ay + ')';
        kids.push(h('g', { key: 'sel', transform: selXf }, selected));
        // last measurement, and the point a measure/line click would snap to
        const ms = this.state.measure;
        if (ms && p.tool === 'measure') {
          const len = Math.hypot(ms.x1 - ms.x0, ms.y1 - ms.y0);
          kids.push(h('line', { key: 'ms', x1: ms.x0, y1: ms.y0, x2: ms.x1, y2: ms.y1, strokeWidth: 1.5, strokeDasharray: '5 3', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' } }));
          [[ms.x0, ms.y0], [ms.x1, ms.y1]].forEach(([x, y], i) => kids.push(h('circle', { key: 'mse' + i, cx: x, cy: y, r: 3.5 / v.s, strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--ink-halo)', stroke: 'var(--ink)' } })));
          kids.push(h('text', { key: 'msl', x: (ms.x0 + ms.x1) / 2 + 8 / v.s, y: (ms.y0 + ms.y1) / 2 - 8 / v.s, fontSize: 12 / v.s, fontWeight: 600, fill: '#B42318', fontFamily: 'IBM Plex Mono, monospace', stroke: '#FFFFFF', strokeWidth: 3 / v.s, paintOrder: 'stroke' }, len.toFixed(2) + ' mm'));
        }
        const hv = this.state.hover;
        if (hv && (p.tool === 'measure' || p.tool === 'line')) {
          const r = 5 / v.s;
          kids.push(hv.kind === 'vertex'
            ? h('rect', { key: 'hv', x: hv.x - r, y: hv.y - r, width: 2 * r, height: 2 * r, fill: 'none', strokeWidth: 1.6, vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' } })
            : h('circle', { key: 'hv', cx: hv.x, cy: hv.y, r, fill: 'none', strokeWidth: 1.6, vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' } }));
        }
        // selection frame + handles
        const b = this.selBoxWorld();
        if (b && !scaling) {
          const dx = moving ? drag.dx : 0, dy = moving ? drag.dy : 0;
          const pad = 8 / v.s;
          const x0 = b.x0 + dx - pad, y0 = b.y0 + dy - pad, x1 = b.x1 + dx + pad, y1 = b.y1 + dy + pad;
          kids.push(h('rect', { key: 'sb', x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: 'none', strokeWidth: 1.2, strokeDasharray: '4 3', vectorEffect: 'non-scaling-stroke', style: { stroke: this.accent() } }));
          const hs = 4 / v.s;
          [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].forEach(([x, y], i) => kids.push(h('rect', { key: 'h' + i, x: x - hs, y: y - hs, width: 2 * hs, height: 2 * hs, strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke', style: { fill: 'var(--ink-halo)', stroke: this.accent() } })));
          if (!moving) {
            // size and area (outlines less the shapes inside them), the area kept until the selection or drawing changes
            const selIds = p.sel || [], key = selIds.join(',');
            if (!this._area || this._area.ents !== p.job.entities || this._area.key !== key) {
              const set = new Set(selIds);
              this._area = { ents: p.job.entities, key, v: CC.areaOf(p.job.entities.filter((e) => set.has(e.id))) };
            }
            const label = (b.x1 - b.x0).toFixed(1) + ' × ' + (b.y1 - b.y0).toFixed(1) + ' mm · ' + Math.round(this._area.v).toLocaleString('en-GB') + ' mm²';
            kids.push(h('text', { key: 'sl', x: x0, y: y1 + 16 / v.s, fontSize: 11 / v.s, style: { fill: this.accent() }, fontFamily: 'IBM Plex Mono, monospace' }, label));
          }
        }
        if (moving && (drag.gx !== null || drag.gy !== null)) {
          const W = this.world();
          if (drag.gx !== null) kids.push(h('line', { key: 'gx', x1: drag.gx, y1: -20, x2: drag.gx, y2: W.h + 20, strokeWidth: 1, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' } }));
          if (drag.gy !== null) kids.push(h('line', { key: 'gy', x1: -20, y1: drag.gy, x2: W.w + 20, y2: drag.gy, strokeWidth: 1, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--ink)' } }));
        }
        if (drag && (drag.kind === 'band' || drag.kind === 'draw')) {
          const x0 = Math.min(drag.x0, drag.x1), y0 = Math.min(drag.y0, drag.y1), w = Math.abs(drag.x1 - drag.x0), hh = Math.abs(drag.y1 - drag.y0);
          const st = { fill: 'none', strokeWidth: 1.3, vectorEffect: 'non-scaling-stroke', style: { stroke: drag.kind === 'band' ? this.accent() : aci.stroke(p.drawAci || 7) } };
          if (drag.kind === 'band') kids.push(h('rect', { key: 'band', x: x0, y: y0, width: w, height: hh, ...st, style: { ...st.style, fill: 'var(--accent-soft)', fillOpacity: 0.5 }, strokeDasharray: '4 3' }));
          else if (drag.tool === 'line' || drag.tool === 'measure') kids.push(h('line', { key: 'pv', x1: drag.x0, y1: drag.y0, x2: drag.x1, y2: drag.y1, ...st, strokeDasharray: drag.tool === 'measure' ? '5 3' : undefined }));
          else if (drag.tool === 'rect') kids.push(h('rect', { key: 'pv', x: x0, y: y0, width: w, height: drag.shift ? w : hh, ...st }));
          else if (drag.tool === 'ellipse') kids.push(h('ellipse', { key: 'pv', cx: x0 + w / 2, cy: y0 + (drag.shift ? w : hh) / 2, rx: w / 2, ry: (drag.shift ? w : hh) / 2, ...st }));
          else if (drag.tool === 'polygon') kids.push(h('path', { key: 'pv', d: 'M' + CC.shapes.polygon(drag.x0, drag.y0, Math.hypot(w, hh), p.polySides || 6).map((q) => q.join(' ')).join('L') + 'Z', ...st }));
          if (drag.kind === 'draw') kids.push(h('text', { key: 'pvl', x: drag.x1 + 10 / v.s, y: drag.y1 - 8 / v.s, fontSize: 11 / v.s, fontFamily: 'IBM Plex Mono, monospace', style: { fill: 'var(--ink)' } }, drag.tool === 'measure' || drag.tool === 'line' ? Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0).toFixed(2) + ' mm' : w.toFixed(1) + ' × ' + hh.toFixed(1)));
        }
      }
      // minor grid = the snapping step; major lines every 5 or 10 steps
      const g = this.gridStep();
      const G = g * (String(g)[0] === '2' ? 5 : 10);
      const defs = h('defs', { key: 'defs' },
        h('pattern', { id: 'lrc-grid-minor', width: g, height: g, patternUnits: 'userSpaceOnUse' }, h('path', { d: 'M' + g + ' 0H0V' + g, fill: 'none', strokeWidth: 1, vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--bed-grid)' } })),
        h('pattern', { id: 'lrc-grid-major', width: G, height: G, patternUnits: 'userSpaceOnUse' }, h('path', { d: 'M' + G + ' 0H0V' + G, fill: 'none', strokeWidth: 1, vectorEffect: 'non-scaling-stroke', style: { stroke: 'var(--bed-grid-major)' } })));
      return h('div', {
        ref: this.root,
        onPointerDown: this.onDown, onPointerMove: this.onMove, onPointerUp: this.onUp, onPointerCancel: this.onUp,
        onContextMenu: (e) => e.preventDefault(),
        onPointerLeave: () => { if (this.state.hover) this.setState({ hover: null }); },
        onDoubleClick: () => { if (this.props.onDouble) this.props.onDouble(); },
        style: { position: 'absolute', inset: 0, overflow: 'hidden', touchAction: 'none', userSelect: 'none' },
        'aria-label': 'Job canvas', role: 'application'
      }, h('svg', { width: '100%', height: '100%', style: { display: 'block' } }, defs, v ? h('g', { transform: 'translate(' + v.tx + ' ' + v.ty + ') scale(' + v.s + ')' }, kids) : null, v ? this.renderRulers() : null));
    }
  }

  // ------------------------------------------------------------ support: bug reports, crashes, updates
  // Reports are folders in the reports folder beside the data folder; nothing is sent.
  const support = {
    async reportBug() {
      const r = await dialog({
        title: 'Report a bug',
        message: 'Saves a report file (app version, recent errors, a screenshot) to attach to a GitHub issue.',
        fields: [
          { key: 'title', label: 'What went wrong (one line)', value: '', full: true },
          { key: 'description', label: 'What happened, and what you expected', type: 'textarea', value: '', full: true, rows: 4 },
          { key: 'steps', label: 'Steps to make it happen again', type: 'textarea', value: '', full: true, rows: 3, placeholder: '1. Import …\n2. Click …' },
          { key: 'includeJob', label: 'Include the current job', type: 'check', value: true },
          { key: 'screenshot', label: 'Include a screenshot of the window', type: 'check', value: true }
        ],
        buttons: [{ label: 'Cancel', value: null }, { label: 'Save report', value: 'ok', primary: true }]
      });
      if (!r) return;
      if (!r.values.title && !r.values.description) return toast('Describe the problem first');
      // let the dialog close so it isn't in the screenshot
      await new Promise((res) => setTimeout(res, 250));
      const res = await window.api.report.bug({ ...r.values, page: location.pathname.split('/').pop() });
      const name = res.zip ? res.zip.split(/[\\/]/).pop() : '';
      const showZip = () => (res.zip ? window.api.app.showItem(res.zip) : window.api.report.openFolder(res.folder));
      const send = await dialog({
        title: res.zip ? 'Bug report saved' : 'Bug report not saved as a file',
        message: (res.zip ? 'Saved as ' + name + '.' : 'You cancelled saving, so there\'s no file to attach (a copy is in Pathline Prepare\'s reports folder).') +
          (res.issueUrl ? '\n\nTo send it to the Pathline Prepare developers, choose Report on GitHub: it opens a GitHub issue in your browser, already filled in' + (res.zip ? ', and shows the report file so you can drag it into the issue.' : '.') + ' You need to be signed in to GitHub. Issues are public, so don\'t attach anything confidential.' : ''),
        buttons: [{ label: 'Close', value: null }].concat(res.zip ? [{ label: 'Show file', value: 'show' }] : []).concat(res.issueUrl ? [{ label: 'Report on GitHub', value: 'github', primary: true }] : [])
      });
      if (!send) return;
      if (send.button === 'show' || send.button === 'github') showZip();
      if (send.button === 'github') window.api.app.openExternal(res.issueUrl).catch(fail);
    },
    openReports: () => window.api.report.openFolder(),
    // What's new: entries [{ version, date, added: [], fixed: [] }], newest first
    showChangelog(entries, title) {
      if (!entries || !entries.length) return;
      const scrim = document.createElement('div');
      scrim.className = 'lrc-scrim';
      const box = document.createElement('div');
      box.className = 'lrc-dlg';
      box.style.maxWidth = '560px';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'What\'s new');
      const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };
      add(box, 'h2', '', title || 'What\'s new');
      for (const c of entries) {
        const sec = add(box, 'section', 'cl-ver');
        add(sec, 'h3', '', 'Pathline Prepare ' + c.version);
        if (c.date) add(sec, 'span', 'lbl', c.date);
        [['New', c.added], ['Fixed', c.fixed]].forEach(([label, list]) => {
          if (!list || !list.length) return;
          add(sec, 'div', 'cl-kind', label);
          const ul = add(sec, 'ul');
          list.forEach((t) => add(ul, 'li', '', t));
        });
      }
      const row = add(box, 'div', 'btns');
      const ok = add(row, 'button', 'primary', 'Got it');
      ok.type = 'button';
      const close = () => { leave(scrim); document.removeEventListener('keydown', onKey, true); };
      const onKey = (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.stopPropagation(); close(); } };
      ok.onclick = close;
      document.addEventListener('keydown', onKey, true);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      ok.focus();
    },
    async whatsNew() { this.showChangelog(await window.api.app.changelog(), 'What\'s new in Pathline Prepare'); },
    // the update window for a given state (used by the test harness)
    showUpdate: (s) => updateWindow(s),
    // Help → Check for updates: an update opens the update window; otherwise says what it found
    async checkUpdates() {
      const s = await window.api.update.check();
      if (['available', 'downloading', 'ready'].includes(s.state)) return updateWindow(s);
      const msg = {
        current: 'Pathline Prepare ' + s.version + ' is up to date.',
        none: 'No Pathline Prepare releases have been published yet. You have version ' + s.version + '.',
        off: 'Update checks aren\'t set up in this copy of Pathline Prepare (version ' + s.version + ').',
        portable: 'This is the portable copy (version ' + s.version + '). It can\'t update itself: download the latest version from the releases page.',
        error: 'Couldn\'t check for updates: ' + (s.message || 'no connection') + '.'
      }[s.state];
      dialog({ title: 'Check for updates', message: msg, buttons: [{ label: 'Close', value: 'ok', primary: true }] });
    }
  };

  // The update window: asks first, then shows the download with a progress
  // bar, then offers Restart and install. Nothing downloads or installs
  // without a click. One window at a time; it follows the states sent by the
  // main process (available → downloading → ready, or error).
  let upd = null;
  const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
  function updateWindow(s) {
    if (!upd) {
      const scrim = document.createElement('div');
      scrim.className = 'lrc-scrim';
      const box = document.createElement('div');
      box.className = 'lrc-dlg';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Pathline Prepare update');
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      upd = { box, close: () => { leave(scrim); upd = null; } };
    }
    const { box } = upd;
    const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };
    const buttons = (list) => {
      const row = add(box, 'div', 'btns');
      list.forEach(([label, run, kind]) => { const b = add(row, 'button', kind || '', label); b.type = 'button'; b.onclick = run; });
    };
    box.textContent = '';
    const v = s.version || '';
    if (s.state === 'available') {
      add(box, 'h2', '', 'Update available');
      add(box, 'p', '', 'Pathline Prepare ' + v + ' is available. You have version ' + (s.current || '') + '.\nDownload it now, then restart Pathline Prepare to install it.');
      buttons([['Later', () => upd.close()], ['Download and install', () => window.api.update.download().then((n) => updateWindow(n)).catch(fail), 'primary']]);
    } else if (s.state === 'downloading') {
      add(box, 'h2', '', 'Downloading Pathline Prepare ' + v);
      const bar = add(box, 'div', 'lrc-progress');
      const fill = add(bar, 'div');
      fill.style.transition = 'width 0.3s ease-out';
      fill.style.width = Math.max(1, Math.min(100, s.percent || 0)) + '%';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuenow', String(Math.round(s.percent || 0)));
      add(box, 'p', 'num', Math.round(s.percent || 0) + ' %' + (s.total ? ' · ' + mb(s.transferred || 0) + ' of ' + mb(s.total) : '') + (s.bytesPerSecond ? ' · ' + mb(s.bytesPerSecond) + '/s' : ''));
      add(box, 'p', 'lbl', 'You can keep working. Hide this window and you\'ll be told when the download has finished.');
      buttons([['Hide', () => upd.close()]]);
    } else if (s.state === 'ready') {
      add(box, 'h2', '', 'Update ready to install');
      add(box, 'p', '', 'Pathline Prepare ' + v + ' has downloaded. Restart to install it: Pathline Prepare closes, installs the update and opens again. You\'ll be asked to save a job with unsaved changes first.');
      buttons([['Later', () => upd.close()], ['Restart and install', () => window.api.update.install(), 'primary']]);
    } else if (s.state === 'error') {
      add(box, 'h2', '', 'Update didn\'t download');
      add(box, 'div', 'note err', s.message || 'The download failed.');
      buttons([['Close', () => upd.close()], ['Try again', () => window.api.update.download().then((n) => updateWindow(n)).catch(fail), 'primary']]);
    } else upd.close();
  }
  if (window.api && window.api.report) {
    // uncaught page errors go to the reports folder's errors.log
    window.addEventListener('error', (e) => { window.api.report.error({ page: location.pathname.split('/').pop(), message: e.message, stack: e.error && e.error.stack }).catch(() => {}); });
    window.addEventListener('unhandledrejection', (e) => { const r = e.reason; window.api.report.error({ page: location.pathname.split('/').pop(), message: String(r && r.message || r), stack: r && r.stack }).catch(() => {}); });
    window.api.report.crashed((d) => toast('Something went wrong inside Pathline Prepare. A crash report was saved.', { kind: 'err', action: 'Show', onAction: () => window.api.report.openFolder(d && d.folder), ms: 12000 }));
    // a crash in the last session (or an unexpected close) is mentioned once
    window.api.report.pending().then((folder) => {
      if (folder) setTimeout(() => toast('Pathline Prepare didn\'t close normally last time. A crash report was saved.', { action: 'Show', onAction: () => window.api.report.openFolder(folder), ms: 12000 }), 1200);
    }).catch(() => {});
    // an update found when Pathline Prepare opens asks first; the window follows the download.
    // With the window hidden, a finished download is mentioned once in a toast.
    const readyToast = (s) => toast('Pathline Prepare ' + s.version + ' is ready to install', { action: 'Restart and install', onAction: () => window.api.update.install(), ms: 20000 });
    window.api.update.onState((s) => {
      if (upd || s.state === 'available') updateWindow(s);
      else if (s.state === 'ready') readyToast(s);
      else if (s.state === 'error') toast('The update didn\'t download: ' + (s.message || 'no connection'), { kind: 'err', action: 'Try again', onAction: () => window.api.update.download().then((n) => updateWindow(n)).catch(fail) });
    });
    // the first page after an update shows what changed since the last version that ran
    window.api.app.whatsNew().then((list) => {
      if (list && list.length) setTimeout(() => support.showChangelog(list, 'Pathline Prepare has been updated to ' + list[0].version), 600);
    }).catch(() => {});
    // after moving to another page: a download in progress shows its window again
    window.api.update.status().then((s) => { if (s.state === 'downloading') updateWindow(s); }).catch(() => {});
  }

  // ------------------------------------------------------------ the workshop's Pathline Monitor
  // Sign in once (the address phones open, the workshop password and a code from the authenticator
  // app), then add any of the workshop's machines. On the workshop network Prepare talks to them
  // directly; anywhere else through Pathline Monitor, where jobs are queued only (Start is pressed
  // at the machine). Asked once on the first start; after that Setup → Machines → Add machine.
  const workshop = {
    // the sign-in window: resolves the workshop's machines, or null when closed
    async signIn(first) {
      const st = await window.api.workshop.status().catch(() => ({}));
      let vals = { address: st.label || '', password: '' }, msg = '';
      for (;;) {
        const r = await dialog({
          title: first ? 'Connect to your workshop' : 'Sign in to your workshop',
          message: (first ? 'Pathline Prepare can send jobs to every machine in your workshop\'s Pathline Monitor, from anywhere. ' : '') +
            'Type the address the phones open and the workshop password, then the 6-digit code the authenticator app shows (Google or Microsoft Authenticator, set up on a phone in Pathline Monitor: Settings, Pathline Prepare).',
          fields: [
            ...(msg ? [{ key: 'msg', type: 'note', label: msg, warn: true }] : []),
            { key: 'address', label: 'Pathline Monitor address', value: vals.address, full: true, placeholder: 'monitor.example.com' },
            { key: 'password', label: 'Workshop password', type: 'password', value: vals.password, full: true },
            { key: 'code', label: 'Code from the authenticator app', value: '', full: true, code: true, placeholder: '6 digits, or a spare code' }
          ],
          buttons: [{ label: first ? 'Not now' : 'Cancel', value: null }, { label: 'Sign in', value: 'ok', primary: true }]
        });
        if (!r) {
          if (first) toast('You can connect later: Setup → Machines → Add machine → Machines in your workshop.', { ms: 8000 });
          return null;
        }
        vals = { address: r.values.address, password: r.values.password };
        try {
          const out = await window.api.workshop.join({ address: r.values.address, password: r.values.password, code: r.values.code });
          toast('Signed in to your workshop', { kind: 'ok' });
          return out.machines || [];
        } catch (e) {
          msg = e.message;
          // a wrong password is typed again; a wrong code keeps the password
          if (/password/i.test(msg)) vals.password = '';
        }
      }
    },
    // which of the workshop's machines to add: resolves the machines added
    async pick(list) {
      const chosen = new Set();
      const free = list.filter((x) => !x.added);
      const mount = (el) => {
        const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
        const box = mk('div', 'found');
        box.setAttribute('role', 'listbox');
        box.setAttribute('aria-multiselectable', 'true');
        box.setAttribute('aria-label', 'Machines in your workshop');
        if (!list.length) box.appendChild(mk('div', 'fmsg', 'No machines in Pathline Monitor yet. Each machine is added there once, from its Pathline Run.'));
        for (const x of list) {
          const b = mk('button', 'list-item');
          b.type = 'button';
          b.setAttribute('role', 'option');
          const t = mk('span', 'fm');
          t.appendChild(mk('b', '', x.name));
          t.appendChild(mk('span', '', [x.kind === 'plotter' ? 'Plotter' : 'Laser', x.model, x.listening ? '' : 'not connected right now'].filter(Boolean).join(' · ')));
          b.appendChild(t);
          if (x.added) { b.disabled = true; b.title = 'Already added as ' + x.added.name; b.appendChild(mk('span', 'tag', 'Added')); }
          else {
            b.setAttribute('aria-selected', 'false');
            b.onclick = () => { const on = !chosen.has(x.id); if (on) chosen.add(x.id); else chosen.delete(x.id); b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); };
          }
          box.appendChild(b);
        }
        el.appendChild(box);
      };
      const r = await dialog({
        title: 'Machines in your workshop',
        message: free.length ? 'Choose the machines to add. On the workshop network Pathline Prepare talks to them directly; anywhere else through Pathline Monitor, where jobs are queued only: Start is pressed at the machine.' : list.length ? 'Every machine in your workshop is added already.' : '',
        noFocus: true,
        fields: [{ key: 'list', type: 'custom', mount }],
        buttons: [{ label: 'Sign out of the workshop', value: 'leave' }, { label: free.length ? 'Cancel' : 'Close', value: null }].concat(free.length ? [{ label: 'Add', value: 'ok', primary: true }] : [])
      });
      if (!r) return [];
      if (r.button === 'leave') {
        if (await confirm('Sign out of your workshop?', 'Machines added from it are then reached on the workshop network only, until this computer signs in again.', 'Sign out')) {
          await window.api.workshop.leave();
          toast('Signed out of your workshop');
        }
        return [];
      }
      if (!chosen.size) return [];
      const added = await window.api.workshop.add([...chosen]);
      if (added.length) toast((added.length === 1 ? added[0].name + ' is' : added.length + ' machines are') + ' added. Their settings are read now.', { kind: 'ok' });
      return added;
    },
    // Setup → Machines → Add machine → Machines in your workshop: signs in first if need be
    async add() {
      const st = await window.api.workshop.status();
      let list = null;
      if (st.connected) {
        try { list = await window.api.workshop.machines(); } catch (e) { if ((await window.api.workshop.status()).connected) throw e; }
      }
      if (!list) list = await workshop.signIn(false);
      return list ? workshop.pick(list) : [];
    },
    // the first start (the Job page): asked once
    async firstStart() {
      const st = await window.api.workshop.status();
      if (st.connected || st.asked) return [];
      await window.api.workshop.asked();
      const list = await workshop.signIn(true);
      return list ? workshop.pick(list) : [];
    }
  };

  // steps: [{ at: CSS selector, title, text }]; steps whose target isn't on the page are skipped
  function tour(steps) {
    const list = steps.filter((st) => { const el = document.querySelector(st.at); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!list.length) return;
    let k = 0;
    const root = document.createElement('div');
    root.className = 'lrc-tour';
    root.style.cssText = 'position:fixed;inset:0;z-index:1000';
    const hole = document.createElement('div');
    hole.style.cssText = 'position:fixed;border-radius:10px;box-shadow:0 0 0 9999px rgba(0,0,0,.55),0 0 0 2px var(--accent);transition:all .2s ease;pointer-events:none';
    const card = document.createElement('div');
    card.setAttribute('role', 'dialog');
    card.style.cssText = 'position:fixed;width:300px;max-width:calc(100vw - 32px);padding:16px;border-radius:12px;background:var(--surface);color:var(--text);box-shadow:var(--shadow-2,0 8px 30px rgba(0,0,0,.3));font:13px var(--font);display:flex;flex-direction:column;gap:10px;transition:top .2s ease,left .2s ease';
    root.append(hole, card);
    document.body.appendChild(root);
    const close = () => { root.remove(); window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', show); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      e.stopPropagation();
    };
    const go = (d) => { if (k + d >= list.length) return close(); k = Math.max(0, k + d); show(); };
    function show() {
      const st = list[k], el = document.querySelector(st.at);
      if (!el) return go(1);
      const r = el.getBoundingClientRect(), pad = 6;
      Object.assign(hole.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' });
      card.innerHTML = '';
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;gap:8px';
      const h = document.createElement('strong'); h.textContent = st.title; h.style.fontSize = '14px';
      const n = document.createElement('span'); n.className = 'lbl'; n.textContent = (k + 1) + ' / ' + list.length;
      head.append(h, n);
      const p = document.createElement('div'); p.textContent = st.text; p.style.cssText = 'color:var(--text-2);line-height:1.45';
      const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
      const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.onclick = fn; return b; };
      const skip = btn('Close', 'tb', close); skip.style.marginRight = 'auto';
      row.append(skip);
      if (k > 0) row.append(btn('Back', 'tb', () => go(-1)));
      row.append(btn(k === list.length - 1 ? 'Done' : 'Next', 'btn-primary', () => go(1)));
      card.append(head, p, row);
      // the card beside the target: below it, else above, else to its side; always on screen
      const cw = Math.min(300, window.innerWidth - 32), ch = card.offsetHeight || 140, gap = 14;
      let top = r.bottom + gap, left = r.left;
      if (top + ch > window.innerHeight - 16) top = r.top - ch - gap;
      if (top < 16) { top = Math.max(16, r.top); left = r.right + gap; if (left + cw > window.innerWidth - 16) left = r.left - cw - gap; }
      card.style.top = Math.max(16, Math.min(window.innerHeight - ch - 16, top)) + 'px';
      card.style.left = Math.max(16, Math.min(window.innerWidth - cw - 16, left)) + 'px';
      card.querySelector('.btn-primary').focus();
    }
    root.addEventListener('pointerdown', (e) => { if (!card.contains(e.target)) e.preventDefault(); });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', show);
    show();
  }

  window.LRC = { toast, tour, fail, dialog, sendDialog, confirm, keys, guardNav, clip, ops, textEntity, JobCanvas, entityD, PX_PER_MM, contextMenu, closeMenu, theme, aci, support, dpiSelect, rowDrag, rowDragStyle, workshop };
})();
