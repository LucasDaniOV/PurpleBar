// Example film script: copy it to <notes>/task-<id>/video/film.mjs, then rewrite the task number, the story, the records and the checks.
// The story here is made up: a bonus entered once as a payslip input is paid twice today, and once with the fix.
// Part 1 films the before side and Part 2 the after side, each served by prepare.sh on the same demo records.
// Usage: node film.mjs part1|part2 dry|record <port>.
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TASK = '1234567';
const PART = process.argv[2] || 'part1';
const MODE = process.argv[3] || 'dry';
const PORT = process.argv[4] || (PART === 'part1' ? '8786' : '8787');
const HOME = process.env.HOME || homedir();
const xdg = (name, fallback) => (process.env[name] || '').startsWith('/') ? process.env[name] : join(HOME, fallback);
// The settings mirror of the todos pane names the kit and the scratch database prefix.
const readConfig = () => {
    try {
        return JSON.parse(readFileSync(process.env.TODOS_CONFIG || join(xdg('XDG_CONFIG_HOME', '.config'), 'todos-pane/config.json'), 'utf8'));
    } catch {
        throw new Error('No todos config yet: start Claude Code once with the todos plugin.');
    }
};
const CONFIG = readConfig();
const KIT = process.env.TODOS_KIT || CONFIG.kit || join(xdg('XDG_DATA_HOME', '.local/share'), 'todos-pane/kit');
// A copy in the task folder still finds cdp.mjs in the kit.
const { launch, sleep } = await import(pathToFileURL(join(KIT, 'tools/video/cdp.mjs')).href);

// The film script sits in the task's video folder, next to demo_ids.json, and the frames of the record mode go there too.
const VIDEO = dirname(fileURLToPath(import.meta.url));
const SCRATCH = process.env.FILM_SCRATCH || `/tmp/claude-${process.getuid()}/film-${TASK}`;
mkdirSync(SCRATCH, { recursive: true });
const FRAMES = MODE === 'record' ? `${VIDEO}/frames` : `${SCRATCH}/dry_frames_${PART}`;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = `${CONFIG.prefix}${TASK}_vid_${PART === 'part1' ? 'before' : 'after'}`;
const HOLD = MODE === 'record' ? 1 : 0.15;
// Ids and amounts of the demo records, written by setup_demo.py on both sides in the same order.
const IDS = JSON.parse(readFileSync(`${VIDEO}/demo_ids.json`, 'utf8'));
const ANN = 'Ann Demo', BEN = 'Ben Demo';
const BONUS = 'Bonus';
// Part 1 starts the frames folder of a record afresh, and Part 2 adds its frames to it.
const FIRST = PART === 'part1';
if (FIRST || MODE !== 'record') rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const s = await launch({ port: MODE === 'record' ? 9445 : 9444, profile: `${SCRATCH}/chrome-film-${PART}-${MODE}` });
const LOG = [];
const log = (...a) => { const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); LOG.push(line); console.log(line); };
const fail = (msg) => { throw new Error(msg); };
const check = (label, cond, detail) => { log((cond ? 'OK   ' : 'FAIL ') + label, detail === undefined ? '' : detail); if (!cond) fail(label + ' ' + JSON.stringify(detail)); };
const hold = (sec) => sleep(sec * 1000 * HOLD);
// Off-camera data changes run a Python script of the video folder through odoo-bin shell on this side's database.
// ODOO_SHELL holds the command up to the database name, such as "<odoo>/odoo-bin shell --addons-path=<odoo>/addons,<enterprise> --no-http -d".
// The script prints exit=0 as its last line once it committed.
const shell = (script) => {
    const out = execSync(`${process.env.ODOO_SHELL} ${DB} < ${VIDEO}/${script}`, { encoding: 'utf8' });
    log('SHELL ' + script + '\n' + out.trim());
    if (!out.includes('exit=0') || /Traceback|Error/.test(out)) fail('shell script failed: ' + script);
    return out;
};
const shots = [];
const captionLines = () => s.js(`(() => { const t = document.querySelector('#__vid_bar .txt'); return t ? Math.round(t.getBoundingClientRect().height / (22 * 1.35)) : 0; })()`);
const say = async (label, html) => {
    await s.caption(label, html);
    const n = await captionLines();
    check('caption fits on two lines', n >= 1 && n <= 2, { lines: n, html });
};
// Caption and outline, then the review PNG once the overlay is painted, then the hold.
const show = async (id, label, html, highlights, holdSec) => {
    await say(label, html);
    await s.highlight(highlights || []);
    await sleep(350);
    const cut = !!(s.rec && !s.rec.on);
    if (cut) await s.resume();
    const t = s.now();
    s.mark(id, { label });
    shots.push({ id, label, start: +t.toFixed(2), caption: html.replace(/<[^>]+>/g, ''), cut });
    await sleep(250);
    await s.png(`${FRAMES}/frame_${id}.png`);
    await hold(holdSec);
};
const syncCursor = async () => s.js(`window.__vid && window.__vid.cursorTo(${s.cursor[0]}, ${s.cursor[1]}); 1`);
const rest = async (x = 1180, y = 640) => { await s.moveTo(x, y, 300); };
const REST_SLIP = [930, 385];
const num = (v) => parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
const same = (a, b) => Math.abs(a - b) < 0.005;

// Screen readers.
const readLines = () => s.js(`Object.fromEntries([...document.querySelectorAll('.o_field_widget[name=line_ids] .o_data_row')].map((r) => {
    const t = (n) => ((r.querySelector('td[name=' + n + ']') || {}).innerText || '').trim();
    return [t('name'), { qty: t('quantity'), rate: t('rate'), base: t('amount'), total: t('total') }];
}))`);
const readInputs = () => s.js(`[...document.querySelectorAll('.o_field_widget[name=input_line_ids] .o_data_row')].map((r) => {
    const t = (n) => ((r.querySelector('td[name=' + n + ']') || {}).innerText || '').replace(/\\s+/g, ' ').trim();
    return { type: t('input_type_id'), amount: t('amount') };
})`);
const readEmployee = () => s.js(`(() => { const w = document.querySelector('.o_form_view .o_field_widget[name=employee_id]');
    if (!w) return null; const i = w.querySelector('input'); return (i && i.value) || w.innerText.replace(/\\s+/g, ' ').trim(); })()`);

// Highlight expressions, evaluated in the page.
const H = {
    line: (name) => ({ expr: `[...document.querySelectorAll('.o_field_widget[name=line_ids] .o_data_row')].find((r) => ((r.querySelector('td[name=name]') || {}).innerText || '').trim() === ${JSON.stringify(name)})`, pad: 1 }),
    input: (name) => ({ expr: `[...document.querySelectorAll('.o_field_widget[name=input_line_ids] .o_data_row')].find((r) => ((r.querySelector('td[name=input_type_id]') || {}).innerText || '').trim() === ${JSON.stringify(name)})`, pad: 1 }),
};

// Off-camera helpers.
const login = async () => {
    await s.goto(`${BASE}/web/login?db=${DB}`);
    await s.waitFor(`document.querySelector('form.oe_login_form:not(.d-none) input#login')`, 'login form', 90000);
    await s.click('input#login'); await s.type('admin', 20);
    await s.click('input#password'); await s.type('admin', 20);
    await s.click('button[type=submit]');
    await s.waitFor(`document.querySelector('.o_main_navbar')`, 'web client', 60000);
    await s.js(`document.cookie = 'cids=${IDS.company}; path=/'; 1`);
    await s.goto(`${BASE}/odoo`);
    await s.waitFor(`document.querySelector('.o_main_navbar')`, 'web client after company switch', 60000);
    await sleep(1000);
    const company = await s.js(`(document.querySelector('.o_switch_company_menu') || {}).innerText`);
    check('active company is the demo company', (company || '').includes(IDS.company_name), company);
};
const openPayslip = async (id, employee) => {
    await s.goto(`${BASE}/odoo/payslips/${id}`);
    await s.waitFor(`document.querySelector('.o_field_widget[name=line_ids] .o_data_row')`, 'payslip ' + id);
    await sleep(1200);
    await syncCursor();
    // The ids come from one side's setup, so the name proves the other side holds the same records.
    const name = await readEmployee();
    check(`payslip ${id} belongs to ${employee}`, (name || '').includes(employee), name);
};
const pressAt = async (x, y) => {
    await s.js(`window.__vid && window.__vid.ripple(${x}, ${y}); 1`).catch(() => {});
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
// Compute Sheet on camera: a neutral caption from the click until `changed` reads the same twice.
const recomputeOnCamera = async (id, label, changed) => {
    await s.highlight([]);
    const p = await s.pointOf(JSON.stringify('button[name=compute_sheet]'));
    if (!p) fail('no Compute Sheet button');
    await s.moveTo(p[0], p[1]);
    await sleep(150);
    const TEXT = 'Compute Sheet clicked: Odoo recomputes the payslip.';
    await say(label, TEXT);
    const t = s.now();
    s.mark(id, { label });
    shots.push({ id, label, start: +t.toFixed(2), caption: TEXT });
    const clickedAt = Date.now();
    await pressAt(p[0], p[1]);
    let prev = null, after = null;
    while (Date.now() - clickedAt < 25000) {
        const v = await changed().catch(() => null);
        if (v && prev && JSON.stringify(prev) === JSON.stringify(v)) { after = v; break; }
        prev = v;
        await sleep(150);
    }
    if (!after) fail('payslip never changed after Compute Sheet');
    log('RECOMPUTE ' + id, { ms: Date.now() - clickedAt, after });
    return after;
};
// Caption after a recompute: set at once, then the review PNG, so no frame pairs the old caption with the new figures.
const showAfter = async (id, label, html, highlights, holdSec) => {
    await say(label, html);
    await s.highlight(highlights || []);
    const t = s.now();
    s.mark(id, { label });
    shots.push({ id, label, start: +t.toFixed(2), caption: html.replace(/<[^>]+>/g, '') });
    await sleep(1200);
    await s.png(`${FRAMES}/frame_${id}.png`);
    await hold(holdSec);
};

const part1 = async () => {
    // Intro card.
    await s.card('<h1>A bonus input paid twice</h1><ol>'
        + '<li>Today: a bonus entered once on the payslip is paid twice.</li>'
        + '<li>With the fix: it is paid once.</li></ol>'
        + `<div class="sub">Task ${TASK}, a made-up example. Recorded in the real Odoo web client on a local demo database.</div>`);
    await show('00', 'Intro', `Task ${TASK}: a bonus entered once on the payslip. Part 1: today. Part 2: with the fix.`, [], 5);
    await s.pause();
    await s.card('');

    // Shot 1: the one bonus input on Ann's payslip.
    await openPayslip(IDS.payslip, ANN);
    const in1 = await readInputs();
    log('S1 inputs', in1);
    check('S1 one Bonus input of the demo amount', in1.length === 1 && in1[0].type === BONUS && same(num(in1[0].amount), IDS.bonus), in1);
    await rest(...REST_SLIP);
    await show('01', 'Part 1 · 1/3', `Ann's payslip holds one <b>${BONUS}</b> input of ${in1[0].amount}.`, [H.input(BONUS)], 6);

    // Shot 2: the salary lines pay it twice.
    const l2 = await readLines();
    log('S2 lines', l2);
    check('S2 the Bonus line pays twice the input, Basic Salary is the demo wage', l2[BONUS] && same(num(l2[BONUS].total), 2 * IDS.bonus)
        && same(num(l2['Basic Salary'].total), IDS.wage), l2);
    await show('02', 'Part 1 · 2/3', `Today the <b>${BONUS}</b> line pays ${l2[BONUS].total}: twice the ${in1[0].amount} entered.`, [H.line(BONUS)], 7);

    // Shot 3: the rule the task wants, with the figures of the shots before.
    const gross = IDS.wage + IDS.bonus;
    check('S3 arithmetic: the wage plus one bonus', same(num(l2['Basic Salary'].total) + num(in1[0].amount), gross), { gross });
    await s.highlight([]);
    await s.card('<h1>What the task asks</h1><ol>'
        + `<li>A bonus input is paid once: <b>${in1[0].amount}</b>.</li>`
        + `<li>The gross pay is the wage plus that bonus: ${l2['Basic Salary'].total} + ${in1[0].amount}.</li></ol>`);
    await show('03', 'Part 1 · 3/3', `The task: a bonus entered once is paid once, so the gross pay is ${l2['Basic Salary'].total} + ${in1[0].amount}.`, [], 8);
    await s.pause();
    await s.card('');
};

const part2 = async () => {
    // Shot 4: the same payslip on the after side, recomputed on camera.
    await openPayslip(IDS.payslip, ANN);
    const l4 = await readLines();
    log('S4 before', l4[BONUS]);
    check('S4 not recomputed yet: the Bonus line still pays twice the input', l4[BONUS] && same(num(l4[BONUS].total), 2 * IDS.bonus), l4);
    await rest(...REST_SLIP);
    await show('04', 'Part 2 · 1/3', `Part 2, with the fix. Ann's payslip, not recomputed yet: <b>${BONUS}</b> ${l4[BONUS].total}. <b>Compute Sheet</b> recomputes it.`,
        [H.line(BONUS)], 6);
    const after = await recomputeOnCamera('04r', 'Part 2 · 1/3', async () => {
        const l = await readLines();
        return l[BONUS] && l['Gross'] && !same(num(l[BONUS].total), 2 * IDS.bonus) ? { bonus: l[BONUS].total, basic: l['Basic Salary'].total, gross: l['Gross'].total } : null;
    });
    check('S4 after: the Bonus line pays the input once, and Gross is Basic Salary plus Bonus', same(num(after.bonus), IDS.bonus)
        && same(num(after.gross), num(after.basic) + num(after.bonus)), after);
    await showAfter('04b', 'Part 2 · 1/3', `After: <b>${BONUS}</b> ${after.bonus}, once. <b>Gross</b> ${after.gross} = ${after.basic} + ${after.bonus}.`,
        [H.line(BONUS), H.line('Gross')], 8);

    // Shot 5: Ben's payslip, recomputed off camera during the pause.
    await s.pause();
    await s.highlight([]);
    shell('recompute_others.py');
    await openPayslip(IDS.payslip2, BEN);
    const l5 = await readLines();
    log('S5 lines', l5[BONUS]);
    check('S5 Ben: the Bonus line pays his input once', l5[BONUS] && same(num(l5[BONUS].total), IDS.bonus2), l5);
    await rest(...REST_SLIP);
    await show('05', 'Part 2 · 2/3', `Ben, with another bonus input: <b>${BONUS}</b> ${l5[BONUS].total}, paid once too.`, [H.line(BONUS)], 7);

    // Shot 6: end card.
    await s.highlight([]);
    await s.card('<h1>With the fix</h1><ol>'
        + `<li>A bonus input is paid once: ${after.bonus} for Ann, ${l5[BONUS].total} for Ben.</li>`
        + `<li>The gross pay is the wage plus the bonus: ${after.gross}.</li></ol>`);
    await show('06', 'Part 2 · 3/3', `A bonus entered once is paid once: ${after.bonus}, and the gross pay is ${after.gross}.`, [], 8);
    await s.pause();
    await s.card('');
};

// Run.
try {
    await login();
    if (MODE === 'record') await s.startRecorder(`${SCRATCH}/take_${PART}_raw`, 15);
    await (PART === 'part1' ? part1() : part2());
} catch (e) {
    log('ERROR', String(e.stack || e.message).slice(0, 1500));
    await s.png(`${FRAMES}/error_${PART}.png`).catch(() => {});
    process.exitCode = 1;
}

if (s.rec) {
    const rec = await s.stopRecorder();
    log('RECORDED', { frames: rec.frames, ticks: rec.timeline.length, seconds: rec.timeline.length / rec.fps });
}
log('SHOTS', shots);
log('CONSOLE_ERRORS', s.errors.slice(0, 10));
writeFileSync(`${VIDEO}/film_${PART}_${MODE}.log`, LOG.join('\n') + '\n');
writeFileSync(`${VIDEO}/shots_${PART}_${MODE}.json`, JSON.stringify(shots, null, 1));
s.close();
process.exit(process.exitCode || 0);
