// Headless Chrome driver for task demo videos: real CDP mouse and keyboard input, page overlays, screencast recording.
// Chrome runs in the system time zone; set TZ before node when a demo needs another one.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The Chrome to run: CHROME_BIN when set, else the first of these names on PATH, the same list the connections check reads.
const CHROMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
export const chromeBin = () => process.env.CHROME_BIN
    || CHROMES.find((name) => (process.env.PATH || '').split(':').some((dir) => dir && existsSync(`${dir}/${name}`)))
    || 'google-chrome';

// Overlay installed in every document: caption bar, highlight boxes, fake cursor, end card.
const OVERLAY = String.raw`
(() => {
  if (window.__vid) return;
  const BAR = 104;
  const state = { targets: [], cursor: [640, 420] };
  const css = document.createElement('style');
  css.textContent = [
    'html body.o_web_client, html body { height: calc(100vh - ' + BAR + 'px) !important; }',
    '#__vid_bar { position: fixed; left: 0; right: 0; bottom: 0; height: ' + BAR + 'px; box-sizing: border-box; z-index: 2147483646;',
    '  background: #111827; color: #f9fafb; display: flex; align-items: center; gap: 20px; padding: 0 28px; pointer-events: none;',
    '  font: 500 22px/1.35 "Liberation Sans", Arial, sans-serif; border-top: 3px solid #f59e0b; }',
    '#__vid_bar .lbl { flex: none; font: 700 14px/1.2 "Liberation Sans", Arial, sans-serif; color: #111827; background: #f59e0b;',
    '  border-radius: 6px; padding: 6px 10px; text-transform: uppercase; letter-spacing: .04em; max-width: 150px; text-align: center; }',
    '#__vid_bar .txt { flex: 1; }',
    '.__vid_box { position: fixed; z-index: 2147483645; pointer-events: none; border: 4px solid #f59e0b; border-radius: 8px;',
    '  box-shadow: 0 0 0 4px rgba(245, 158, 11, .30); display: none; }',
    '#__vid_cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; width: 26px; height: 26px;',
    '  transition: transform .5s cubic-bezier(.4, 0, .2, 1); }',
    '.__vid_ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 34px; height: 34px; margin: -17px 0 0 -17px;',
    '  border-radius: 50%; border: 3px solid #f59e0b; animation: __vid_rip .6s ease-out forwards; }',
    '@keyframes __vid_rip { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.4); opacity: 0; } }',
    '#__vid_card { position: fixed; left: 0; right: 0; top: 0; bottom: ' + BAR + 'px; z-index: 2147483647; display: none; align-items: center; justify-content: center;',
    '  background: #111827; color: #f9fafb; font: 400 28px/1.45 "Liberation Sans", Arial, sans-serif; }',
    '#__vid_card .in { max-width: 980px; }',
    '#__vid_card h1 { font: 700 40px/1.2 "Liberation Sans", Arial, sans-serif; color: #f59e0b; margin: 0 0 28px; }',
    '#__vid_card ol { margin: 0; padding-left: 40px; } #__vid_card li { margin: 0 0 18px; }',
    '#__vid_card .sub { margin-top: 30px; font-size: 20px; color: #9ca3af; }',
    '#__vid_pixel { position: fixed; left: 0; top: 0; width: 1px; height: 1px; z-index: 2147483647; pointer-events: none; background: #000; opacity: .02; }',
  ].join('\n');
  const el = (tag, attrs, parent) => { const e = document.createElement(tag); Object.assign(e, attrs); (parent || document.documentElement).appendChild(e); return e; };
  let bar, lbl, txt, cursor, card, pixel;
  function ensure() {
    if (!css.isConnected) document.documentElement.appendChild(css);
    if (!bar || !bar.isConnected) {
      bar = el('div', { id: '__vid_bar' });
      lbl = el('div', { className: 'lbl' }, bar);
      txt = el('div', { className: 'txt' }, bar);
    }
    if (!cursor || !cursor.isConnected) {
      cursor = el('div', { id: '__vid_cursor', innerHTML: '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M3 2 L3 21 L8.5 16 L12.5 24.5 L16 23 L12 14.8 L19.5 14.8 Z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>' });
      cursor.style.transform = 'translate(' + state.cursor[0] + 'px,' + state.cursor[1] + 'px)';
    }
    if (!card || !card.isConnected) card = el('div', { id: '__vid_card' });
    if (!pixel || !pixel.isConnected) pixel = el('div', { id: '__vid_pixel' });
  }
  function rectOf(nodes) {
    let r = null;
    for (const n of nodes) {
      if (!n || !n.getClientRects || !n.getClientRects().length) continue;
      const b = n.getBoundingClientRect();
      if (!b.width && !b.height) continue;
      r = r ? { l: Math.min(r.l, b.left), t: Math.min(r.t, b.top), r: Math.max(r.r, b.right), b: Math.max(r.b, b.bottom) }
            : { l: b.left, t: b.top, r: b.right, b: b.bottom };
    }
    return r;
  }
  function update() {
    ensure();
    for (const t of state.targets) {
      let nodes = [];
      try { const v = t.fn(); nodes = !v ? [] : (v.length !== undefined && !v.tagName ? [...v] : [v]); } catch (e) { nodes = []; }
      const r = rectOf(nodes);
      if (!r) { t.box.style.display = 'none'; continue; }
      const p = t.pad;
      const s = t.box.style;
      const vals = { left: (r.l - p) + 'px', top: (r.t - p) + 'px', width: (r.r - r.l + 2 * p) + 'px', height: (r.b - r.t + 2 * p) + 'px', display: 'block' };
      for (const k in vals) if (s[k] !== vals[k]) s[k] = vals[k];
    }
  }
  setInterval(update, 120);
  window.__vid = {
    caption(label, text) { ensure(); lbl.textContent = label; txt.innerHTML = text; },
    highlight(list) {
      for (const t of state.targets) t.box.remove();
      state.targets = (list || []).map((x) => ({ fn: new Function('return (' + x.expr + ')'), pad: x.pad === undefined ? 4 : x.pad, box: el('div', { className: '__vid_box' }) }));
      update();
    },
    cursorTo(x, y) { ensure(); state.cursor = [x, y]; cursor.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; },
    ripple(x, y) { ensure(); const r = el('div', { className: '__vid_ripple' }); r.style.left = x + 'px'; r.style.top = y + 'px'; setTimeout(() => r.remove(), 700); },
    card(html) { ensure(); if (html) { card.innerHTML = '<div class="in">' + html + '</div>'; card.style.display = 'flex'; } else { card.style.display = 'none'; } },
    poke() { ensure(); pixel.style.opacity = pixel.style.opacity === '0.02' ? '0.03' : '0.02'; },
    restore(s) { ensure(); if (s.cursor) { this.cursorTo(...s.cursor); } if (s.caption) this.caption(...s.caption); },
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensure); else ensure();
})();
`;

export async function launch({ port = 9241, profile, width = 1280, height = 800, args = [] }) {
    rmSync(profile, { recursive: true, force: true });
    const chrome = spawn(chromeBin(), ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
        '--force-color-profile=srgb', '--lang=en-US', ...args, 'about:blank'], { stdio: 'ignore' });
    // Chrome stops when node exits, also when launch throws or hangs before its caller can close it.
    process.once('exit', () => chrome.kill());
    let target;
    for (let i = 0; i < 100 && !target; i++) {
        try { target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(200); }
    }
    if (!target) throw new Error('chrome devtools endpoint never came up');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let seq = 0;
    const pending = new Map();
    const listeners = [];
    const errors = [];
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
        if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
        for (const l of listeners) l(msg);
    });
    const send = (method, params = {}) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: OVERLAY });
    const s = { chrome, ws, send, errors, listeners, width, height, cursor: [640, 420] };

    s.js = async (expr) => {
        const m = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        if (m.error) throw new Error(m.error.message);
        if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || 'eval error: ' + expr.slice(0, 200));
        return m.result.result.value;
    };
    s.overlay = async () => { await s.js(OVERLAY + '; 1'); };
    s.waitFor = async (expr, label, ms = 20000) => {
        const t = Date.now();
        let last;
        while (Date.now() - t < ms) {
            try { if (await s.js(`!!(${expr})`)) return; } catch (e) { last = e; }
            await sleep(200);
        }
        const st = await s.js(`({url: location.href, text: document.body ? document.body.innerText.slice(0, 400) : ''})`).catch(() => ({}));
        throw new Error('timeout: ' + label + ' :: ' + JSON.stringify(st) + (last ? ' :: ' + last.message : ''));
    };
    // Fake cursor glides to the point, then real CDP mouse events fire there.
    s.moveTo = async (x, y, ms = 550) => {
        const [x0, y0] = s.cursor;
        await s.js(`window.__vid && window.__vid.cursorTo(${x}, ${y}); 1`).catch(() => {});
        const steps = 6;
        for (let i = 1; i <= steps; i++) {
            const px = x0 + ((x - x0) * i) / steps, py = y0 + ((y - y0) * i) / steps;
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py });
            await sleep(ms / steps);
        }
        s.cursor = [x, y];
    };
    s.mouse = async (x, y, { after = 900 } = {}) => {
        await s.moveTo(x, y);
        await sleep(150);
        await s.js(`window.__vid && window.__vid.ripple(${x}, ${y}); 1`).catch(() => {});
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await sleep(after);
    };
    // Center of the first visible element returned by a JS expression (element, array or selector string).
    s.pointOf = async (expr, { dx = 0.5, dy = 0.5, scroll = true } = {}) => s.js(`(() => {
        let v = ${expr};
        if (typeof v === 'string') v = [...document.querySelectorAll(v)];
        const list = !v ? [] : (v.length !== undefined && !v.tagName ? [...v] : [v]);
        const e = list.find((n) => n && n.getClientRects().length);
        if (!e) return null;
        if (${scroll}) e.scrollIntoView({block: 'nearest'});
        const r = e.getBoundingClientRect();
        return [Math.round(r.x + r.width * ${dx}), Math.round(r.y + r.height * ${dy})];
    })()`);
    // click: CSS selector; clickJs: JS expression returning an element or a list.
    s.click = async (selector, label, opts = {}) => {
        const c = await s.pointOf(JSON.stringify(selector), opts);
        if (!c) throw new Error('no element: ' + (label || selector));
        await s.mouse(c[0], c[1], opts);
    };
    s.clickJs = async (expr, label, opts = {}) => {
        const c = await s.pointOf(expr, opts);
        if (!c) throw new Error('no element: ' + (label || expr));
        await s.mouse(c[0], c[1], opts);
    };
    // Deepest visible element under scope whose trimmed text equals text.
    s.textEl = (scope, text) => `(() => { const all = [...document.querySelectorAll(${JSON.stringify(scope)} + ' *')].filter(e => e.getClientRects().length && e.innerText && e.innerText.trim() === ${JSON.stringify(text)}); return all.find(e => !all.some(o => o !== e && e.contains(o))) || null; })()`;
    s.clickText = async (scope, text, opts = {}) => {
        const c = await s.pointOf(s.textEl(scope, text), opts);
        if (!c) throw new Error(`no text "${text}" in ${scope}`);
        await s.mouse(c[0], c[1], opts);
    };
    s.type = async (text, delay = 85) => {
        for (const ch of text) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
            await sleep(delay);
        }
        await sleep(500);
    };
    const KEYS = { Escape: ['Escape', 27], Enter: ['Enter', 13], Tab: ['Tab', 9], Backspace: ['Backspace', 8], ArrowDown: ['ArrowDown', 40] };
    s.key = async (name, modifiers = 0, after = 600) => {
        const [code, vk] = KEYS[name] || [`Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)];
        const extra = name === 'Enter' ? { text: '\r' } : {};
        if (name === 'a' && modifiers === 2) extra.commands = ['selectAll'];
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, ...extra });
        if (name === 'Enter') await send('Input.dispatchKeyEvent', { type: 'char', key: name, code, windowsVirtualKeyCode: vk, modifiers, text: '\r' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers });
        await sleep(after);
    };
    s.goto = async (url) => { await send('Page.navigate', { url }); await sleep(1200); };
    s.png = async (path) => {
        const m = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path, Buffer.from(m.result.data, 'base64'));
        return path;
    };
    s.caption = async (label, html) => s.js(`window.__vid.caption(${JSON.stringify(label)}, ${JSON.stringify(html)}); 1`);
    s.highlight = async (list) => s.js(`window.__vid.highlight(${JSON.stringify(list)}); 1`);
    s.card = async (html) => s.js(`window.__vid.card(${JSON.stringify(html || '')}); 1`);

    // Recording: screencast frames go to disk; a fixed-rate ticker appends the latest frame while recording is on.
    s.rec = null;
    s.startRecorder = async (dir, fps = 15) => {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const rec = { dir, fps, frames: 0, last: -1, on: false, timeline: [], marks: [], t0: 0, due: 0 };
        s.rec = rec;
        listeners.push((msg) => {
            if (msg.method !== 'Page.screencastFrame') return;
            send('Page.screencastFrameAck', { sessionId: msg.params.sessionId });
            const idx = rec.frames++;
            writeFileSync(`${dir}/f${String(idx).padStart(6, '0')}.jpg`, Buffer.from(msg.params.data, 'base64'));
            rec.last = idx;
        });
        await send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: s.width, maxHeight: s.height, everyNthFrame: 1 });
        rec.timer = setInterval(() => {
            if (!rec.on || rec.last < 0) return;
            const target = Math.floor(((Date.now() - rec.t0) / 1000) * fps);
            while (rec.due < target) { rec.timeline.push(rec.last); rec.due++; }
        }, 1000 / fps / 2);
    };
    s.resume = async () => {
        const rec = s.rec;
        if (!rec || rec.on) return;
        const before = rec.frames;
        for (let i = 0; i < 50 && rec.frames === before; i++) { await s.js('window.__vid && window.__vid.poke(); 1').catch(() => {}); await sleep(60); }
        rec.t0 = Date.now() - (rec.timeline.length / rec.fps) * 1000;
        rec.due = rec.timeline.length;
        rec.on = true;
    };
    s.pause = async () => { if (s.rec) { s.rec.on = false; } };
    s.now = () => (s.rec ? s.rec.timeline.length / s.rec.fps : 0);
    s.mark = (name, extra = {}) => { if (s.rec) s.rec.marks.push({ name, t: +s.now().toFixed(2), ...extra }); };
    s.stopRecorder = async () => {
        const rec = s.rec;
        rec.on = false;
        clearInterval(rec.timer);
        await send('Page.stopScreencast');
        writeFileSync(`${rec.dir}/timeline.json`, JSON.stringify({ fps: rec.fps, timeline: rec.timeline, marks: rec.marks }));
        return rec;
    };
    s.close = () => { try { chrome.kill(); } catch {} };
    return s;
}
