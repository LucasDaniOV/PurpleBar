// Draws the head of the todos list: Odoo's logo, a thin bar and the login in capitals, grey on a clear background.
// Usage: node tools/logo.mjs <login> <out.png>.
// The pane runs it at a session start where no picture is there yet, so a PNG put there by hand stays.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { launch, sleep } from './video/cdp.mjs';

const [login, out] = process.argv.slice(2);
if (!login || !out) {
    console.error('Usage: node tools/logo.mjs <login> <out.png>');
    process.exit(2);
}
// launch drives Chrome through the global WebSocket of node 22, so an older node stops before any Chrome starts.
if (typeof WebSocket === 'undefined') {
    console.error('logo.mjs: needs node 22 or newer');
    process.exit(1);
}
// launch waits up to 20 s for Chrome and the pane gives up after 45 s, so this script stops itself in between.
const LIMIT_MS = 30000;
const SVG = readFileSync(new URL('../assets/odoo_logo.svg', import.meta.url)).toString('base64');
// launch removes the profile and Chrome makes it again, so it sits in a folder that only this user can write to.
const profile = join(mkdtempSync(join(tmpdir(), 'todos-logo-')), 'profile');
// The picture takes its name only once whole, so a draw that fails leaves no file.
const part = `${out}.${process.pid}.part`;
let browser;
let timer;

// The exit comes whatever the cleaning meets, so a cleaning that throws never starts it over.
const stop = async (code, why = '') => {
    clearTimeout(timer);
    try {
        if (why) console.error(`logo.mjs: ${why}`);
        rmSync(part, { force: true });
        if (browser) {
            const gone = new Promise((resolve) => browser.chrome.once('exit', resolve));
            // Closed this way, Chrome also removes the folder it keeps in TMPDIR, which a kill leaves behind.
            browser.send('Browser.close').catch(() => {});
            await Promise.race([gone, sleep(5000)]);
            browser.close();
        }
        rmSync(dirname(profile), { recursive: true, force: true, maxRetries: 5 });
    } finally {
        process.exit(code);
    }
};
// A crash, such as a CHROME_BIN that names no file, goes through stop too, so the folder of the profile goes with it.
process.on('uncaughtException', (error) => void stop(1, error.message));
// node skips its exit event on a SIGTERM, and that event is what stops Chrome.
// So a SIGTERM goes through stop as well.
process.on('SIGTERM', () => void stop(1, 'SIGTERM'));
timer = setTimeout(() => void stop(1, `no picture after ${LIMIT_MS / 1000} s`), LIMIT_MS);

// A port nobody listens on: the system picks one for a server that closes again at once.
const freePort = () => new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

// Runs in the page: lays the logo, the bar and the login out on one baseline, and answers the box around their ink.
// The sizes and gaps are in pixels of Odoo's logo at its own size, and the capitals stand about as tall as its o.
const lay = async (svg, text) => {
    const row = document.body.appendChild(document.createElement('div'));
    row.style.cssText = 'display: inline-block; margin: 50px; white-space: nowrap';
    const logo = row.appendChild(new Image(621, 196));
    logo.src = `data:image/svg+xml;base64,${svg}`;
    const bar = row.appendChild(document.createElement('span'));
    bar.style.cssText = 'display: inline-block; width: 8px; height: 150px; margin-left: 56px; border-radius: 4px; background: #8F8F8F';
    const name = row.appendChild(document.createElement('span'));
    name.textContent = text;
    // A canvas measures the ink of the text, which the layout boxes of the page leave out.
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = 'bold 100px Roboto, sans-serif';
    const size = 14800 / pen.measureText('H').actualBoundingBoxAscent;
    const font = `bold ${size}px Roboto, sans-serif`;
    const spacing = `${0.03 * size}px`;
    pen.font = font;
    pen.letterSpacing = spacing;
    const ink = pen.measureText(text);
    name.style.cssText = `font: ${font}; letter-spacing: ${spacing}; color: #8F8F8F; margin-left: ${65 + ink.actualBoundingBoxLeft}px`;
    await logo.decode();
    const at = logo.getBoundingClientRect();
    const left = Math.floor(at.left) - 2;
    const top = Math.floor(Math.min(at.top, at.bottom - ink.actualBoundingBoxAscent)) - 2;
    const right = Math.ceil(name.getBoundingClientRect().left + ink.actualBoundingBoxRight) + 2;
    const bottom = Math.ceil(at.bottom + Math.max(0, ink.actualBoundingBoxDescent)) + 2;
    return { x: left, y: top, width: right - left, height: bottom - top };
};

try {
    // The page needs no network, so Chrome resolves no host during the draw.
    // Without component updates, Chrome also downloads nothing into a TMPDIR folder that it may leave behind at close.
    const args = ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-component-update'];
    browser = await launch({ port: await freePort(), profile, width: 1600, height: 400, args });
    const box = await browser.js(`(${lay})(${JSON.stringify(SVG)}, ${JSON.stringify(login.toUpperCase())})`);
    await browser.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    // The pane shows no picture over 4096 pixels a side, so a long login is drawn smaller.
    const shot = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...box, scale: Math.min(1, 4000 / box.width) } });
    if (shot.error) throw new Error(shot.error.message);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(part, Buffer.from(shot.result.data, 'base64'));
    renameSync(part, out);
} catch (error) {
    await stop(1, error.message);
}
await stop(0);
