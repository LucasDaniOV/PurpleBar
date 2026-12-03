#!/usr/bin/env node
// Zero-dependency driver for a running Odoo server, Community core plus the Enterprise addons.
// JSON-RPC goes through node's global fetch, with no browser: models, compute methods and onchanges.
// CDP drives headless Chrome over node's global WebSocket: views, JS widgets and screenshots.
// There is no npm install step and no package.json on purpose, so it runs wherever node 22 does.
// Usage, as SKILL.md next to it says: node "$TODOS_KIT/skills/run-odoo-enterprise/driver.mjs" <command> [args].
// The server and the login come from RUN_ODOO_URL, RUN_ODOO_DB, RUN_ODOO_LOGIN and RUN_ODOO_PASSWORD.
// The odoo.com skill reads ODOO_URL and its siblings, so this driver never does.

import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const URL_BASE = process.env.RUN_ODOO_URL || 'http://127.0.0.1:8169';
const DB = process.env.RUN_ODOO_DB || '';
const LOGIN = process.env.RUN_ODOO_LOGIN || 'admin';
const PASSWORD = process.env.RUN_ODOO_PASSWORD || 'admin';
const CHROME = process.env.CHROME_BIN || 'google-chrome';
const CDP_PORT = Number(process.env.CDP_PORT || 9222);

const log = (...a) => console.error('[driver]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// JSON-RPC.

// Odoo hands out a session_id cookie even for anonymous calls.
// Having a cookie does not mean being logged in, so auth is tracked apart.
let sessionCookie = null;
let authenticated = false;

async function rpcRaw(path, params) {
  const res = await fetch(URL_BASE + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params }),
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) {
    if (c.startsWith('session_id=')) sessionCookie = c.split(';')[0];
  }
  const body = await res.json();
  if (body.error) {
    const d = body.error.data || {};
    throw new Error(`${d.name || body.error.message}: ${d.message || ''}\n${d.debug || ''}`);
  }
  return body.result;
}

// Every command logs in, so none runs without a database name.
const needDb = () => {
  if (!DB) throw new Error('set RUN_ODOO_DB to the database to drive, such as one of your scratch databases');
};

async function authenticate() {
  if (authenticated) return;
  needDb();
  const r = await rpcRaw('/web/session/authenticate', { db: DB, login: LOGIN, password: PASSWORD });
  if (!r || !r.uid) throw new Error(`login failed for ${LOGIN}@${DB}`);
  authenticated = true;
  log(`authenticated uid=${r.uid} db=${r.db} server=${r.server_version}`);
  return r;
}

// callKw(model, method, args, kwargs) returns whatever the model method returns.
async function callKw(model, method, args = [], kwargs = {}) {
  await authenticate();
  return rpcRaw('/web/dataset/call_kw', { model, method, args, kwargs });
}

// CDP.

let chromeProc = null;

async function chromeEndpoint() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      return (await r.json()).webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('chrome devtools endpoint never came up');
}

async function launchChrome() {
  const profile = join(tmpdir(), `odoo-cdp-${process.pid}`);
  const args = [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--window-size=1920,1080',
    'about:blank',
  ];
  chromeProc = spawn(CHROME, args, { stdio: 'ignore', detached: false });
  await chromeEndpoint();
  log('chrome up on CDP port', CDP_PORT);
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  static async open() {
    // /json/new needs PUT on modern Chrome, where GET returns 405.
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' });
    const target = await r.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    const page = new Page(ws);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Log.enable');
    return page;
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 60000);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  // Evaluates an expression in the page, awaits promises and returns a JSON value.
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error('page eval threw: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }

  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"');
  }

  // Polls a JS boolean expression until it is true.
  // Everything in the Odoo web client is async, so this is how to wait for anything.
  async waitFor(expr, timeoutMs = 30000, label = null) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await this.eval(`!!(${expr})`)) return true;
      } catch { /* Mid-navigation, so it tries again. */ }
      await sleep(200);
    }
    // Dumps what the page really is, since a bare timeout tells nothing.
    let where = '';
    try {
      where = await this.eval(`JSON.stringify({
        url: location.href, title: document.title,
        bodyClass: document.body && document.body.className,
        text: (document.body ? document.body.innerText : '').slice(0, 400)
      })`);
    } catch (e) { where = `(could not inspect page: ${e.message})`; }
    throw new Error(`waitFor timed out after ${timeoutMs}ms: ${label || expr}\npage state: ${where}`);
  }

  // Logs in with the JSON-RPC call inside the page, so Chrome keeps the session cookie.
  // Faking a form submit on /web/login is flakier.
  async login() {
    await this.goto(`${URL_BASE}/web/login`);
    const uid = await this.eval(`
      fetch('/web/session/authenticate', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({jsonrpc:'2.0',method:'call',params:{
          db: ${JSON.stringify(DB)}, login: ${JSON.stringify(LOGIN)}, password: ${JSON.stringify(PASSWORD)}}})
      }).then(r => r.json()).then(j => j.result && j.result.uid)
    `);
    if (!uid) throw new Error(`in-page login failed for ${LOGIN}@${DB}`);
    log('in-page login ok, uid=', uid);
    return uid;
  }

  // Waits until the backend web client really rendered a view.
  async waitForWebClient() {
    try {
      await this.waitFor('document.querySelector(".o_action_manager")', 45000, 'web client action manager');
    } catch (e) {
      // By far the most common cause on a dev box, and the least obvious, is a Community checkout older than the Enterprise one.
      // EnterpriseNavBar then asks for refs that Community's NavBar does not define.
      // Saying so beats a bare timeout.
      const errs = this.pageErrors().join('\n');
      if (/Ref is undefined or null/.test(errs) || /EnterpriseNavBar/.test(errs)) {
        throw new Error(
          `${e.message}\n\n` +
          `>>> The web client crashed while mounting EnterpriseNavBar.\n` +
          `>>> This almost always means the Community checkout is out of sync with\n` +
          `>>> this Enterprise checkout. Fix: git -C ../odoo pull\n\n` +
          `first page error: ${errs.split('\n')[0]}`);
      }
      throw new Error(`${e.message}\n\npage errors:\n${errs || '(none)'}`);
    }
    await this.waitFor(
      'document.querySelectorAll(".o_view_controller, .o_action_manager .o_form_view, .o_action_manager .o_list_view, .o_home_menu, .o_kanban_view").length > 0',
      45000, 'a rendered view');
    // The first paint settles, so screenshots are not half empty.
    await sleep(1200);
  }

  async click(selector) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({block:'center'});
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`click: no element matching ${selector}`);
    await sleep(800);
  }

  // Clicks the first element matching `selector` whose trimmed text equals `text`.
  // Odoo's UI is mostly addressed by labels (menu items, day cells, status bar buttons), which have no stable id.
  async clickText(selector, text) {
    const ok = await this.eval(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find(e => e.innerText.trim() === ${JSON.stringify(text)});
      if (!el) return false;
      el.scrollIntoView({block:'center'});
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`clickText: no ${selector} with text "${text}"`);
    await sleep(800);
  }

  async type(selector, text) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event('input', {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
    })()`);
    if (!ok) throw new Error(`type: no element matching ${selector}`);
    await sleep(500);
  }

  async screenshot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(path, Buffer.from(data, 'base64'));
    log('screenshot ->', path);
    return path;
  }

  // Anything the web client logged as an error.
  // Log.entryAdded alone is not enough, since an Owl mount crash surfaces as Runtime.exceptionThrown.
  // Odoo's own error handler reports through console.error.
  pageErrors() {
    const out = [];
    for (const e of this.events) {
      if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') {
        out.push('[log] ' + e.params.entry.text);
      } else if (e.method === 'Runtime.exceptionThrown') {
        const d = e.params.exceptionDetails;
        out.push('[exception] ' + (d.exception?.description || d.text));
      } else if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') {
        out.push('[console] ' + e.params.args.map((a) => a.description || a.value).join(' '));
      }
    }
    return out;
  }
}

function shutdown() {
  if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGKILL');
}

// Commands.

// Opens an action by xml id (such as hr_payroll.action_hr_payslip_form) or by database id, and screenshots it.
// This is how to look at a view just edited.
async function cmdShot(outfile, target) {
  await launchChrome();
  const page = await Page.open();
  await page.login();
  let url = `${URL_BASE}/odoo`;
  if (target) {
    url = /^https?:/.test(target)
      ? target
      : `${URL_BASE}/odoo/action-${encodeURIComponent(target)}`;
  }
  log('navigating to', url);
  await page.goto(url);
  await page.waitForWebClient();
  await page.screenshot(outfile);
  const errs = page.pageErrors();
  if (errs.length) log('PAGE ERRORS:\n' + errs.join('\n'));
  console.log(JSON.stringify({ ok: true, url, screenshot: outfile, pageErrors: errs }, null, 2));
}

// End-to-end smoke test: the server answers, RPC works, the Enterprise addons are really loaded, the web client renders and a screenshot lands on disk.
async function cmdSmoke(outfile = '/tmp/odoo-smoke.png') {
  const ver = await rpcRaw('/web/webclient/version_info', {});
  const enterprise = String(ver.server_serie || ver.server_version || '').includes('+e') ||
    String(ver.server_version || '').includes('+e');
  log('version_info:', JSON.stringify(ver));

  await authenticate();
  const mods = await callKw('ir.module.module', 'search_read',
    [[['state', '=', 'installed']], ['name']]);
  const names = mods.map((m) => m.name);
  log(`${names.length} modules installed`);

  await launchChrome();
  const page = await Page.open();
  await page.login();
  await page.goto(`${URL_BASE}/odoo/settings`);
  await page.waitForWebClient();
  const title = await page.eval('document.title');
  await page.screenshot(outfile);
  const errs = page.pageErrors();

  console.log(JSON.stringify({
    ok: true,
    url: URL_BASE,
    db: DB,
    server_version: ver.server_version,
    enterprise_addons_loaded: enterprise,
    installed_modules: names.length,
    page_title: title,
    screenshot: outfile,
    pageErrors: errs,
  }, null, 2));
}

async function cmdRpc(model, method, argsJson = '[]', kwargsJson = '{}') {
  const r = await callKw(model, method, JSON.parse(argsJson), JSON.parse(kwargsJson));
  console.log(JSON.stringify(r, null, 2));
}

// Line-oriented REPL, for driving through tmux send-keys.
// Commands: goto <url|action-xmlid>, click <sel>, type <sel>|<text>, eval <js>, waitfor <js>, shot <path>, rpc <model> <method> <argsJson> [kwargsJson], errors and quit.
async function cmdRepl() {
  await launchChrome();
  const page = await Page.open();
  await page.login();
  console.log('READY');
  const rl = (await import('node:readline')).createInterface({ input: process.stdin });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [cmd, ...rest] = trimmed.split(/\s+/);
    const arg = trimmed.slice(cmd.length).trim();
    try {
      switch (cmd) {
        case 'goto': {
          const url = /^https?:/.test(arg) ? arg : `${URL_BASE}/odoo/action-${arg}`;
          await page.goto(url);
          await page.waitForWebClient();
          console.log('OK ' + url);
          break;
        }
        case 'click': await page.click(arg); console.log('OK'); break;
        case 'type': {
          // In "type <selector>|<text>" the pipe matters, since Odoo selectors are full of spaces (".o_field_widget[name=name] input").
          const i = arg.indexOf('|');
          if (i === -1) { console.log('ERR type needs: type <selector>|<text>'); break; }
          await page.type(arg.slice(0, i).trim(), arg.slice(i + 1));
          console.log('OK');
          break;
        }
        case 'clicktext': {
          const i = arg.indexOf('|');
          if (i === -1) { console.log('ERR clicktext needs: clicktext <selector>|<text>'); break; }
          await page.clickText(arg.slice(0, i).trim(), arg.slice(i + 1).trim());
          console.log('OK');
          break;
        }
        case 'waitfor': await page.waitFor(arg, 30000); console.log('OK'); break;
        case 'eval': console.log('OK ' + JSON.stringify(await page.eval(arg))); break;
        case 'shot': console.log('OK ' + await page.screenshot(arg || '/tmp/odoo-repl.png')); break;
        case 'rpc': {
          const [model, method, ...j] = rest;
          const raw = j.join(' ');
          const m = raw.match(/^(\[.*\])\s*(\{.*\})?$/s);
          const r = await callKw(model, method, m ? JSON.parse(m[1]) : [], m && m[2] ? JSON.parse(m[2]) : {});
          console.log('OK ' + JSON.stringify(r));
          break;
        }
        case 'errors': console.log('OK ' + JSON.stringify(page.pageErrors())); break;
        case 'quit': rl.close(); shutdown(); process.exit(0);
        default: console.log('ERR unknown command: ' + cmd);
      }
    } catch (e) {
      console.log('ERR ' + e.message.split('\n')[0]);
    }
  }
}

// Main.

const [cmd, ...args] = process.argv.slice(2);
const commands = { shot: cmdShot, smoke: cmdSmoke, rpc: cmdRpc, repl: cmdRepl };

if (!commands[cmd]) {
  console.error(`usage: driver.mjs <smoke|shot|rpc|repl> [args]
  smoke [outfile.png]                       full check: rpc + web client + screenshot
  shot  <outfile.png> [action-xmlid|url]    screenshot a backend view
  rpc   <model> <method> [argsJson] [kwargsJson]
  repl                                      stdin command loop (drive under tmux)
env: RUN_ODOO_URL (${URL_BASE})  RUN_ODOO_DB (${DB || 'needed'})  RUN_ODOO_LOGIN (${LOGIN})  RUN_ODOO_PASSWORD  CDP_PORT (${CDP_PORT})`);
  process.exit(2);
}

try {
  needDb();
  await commands[cmd](...args);
  shutdown();
  process.exit(0);
} catch (e) {
  console.error('[driver] FAILED:', e.message);
  shutdown();
  process.exit(1);
}
