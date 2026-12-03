// Records a browser check as PNG frames for the review panel, plus video.mp4 when ffmpeg is installed.
// It attaches to a Chrome tab that a driver already controls over CDP, and never changes the page.
// A driver imports attach(), calls start() before the steps it wants to show and stop() after them.
// From a shell: node record_frames.mjs --port <port> --dir <dir> --seconds <n>, plus --target <tab id or URL part> when Chrome has several tabs.
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The pane hands a frame to the terminal as bytes, and the terminal takes at most 2 MiB.
const MAX_BYTES = 2 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frameName = (n) => `frame-${String(n).padStart(4, '0')}.png`;
// A PNG header holds the width and the height as big-endian numbers at bytes 16 and 20.
const pngSize = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
const hasFfmpeg = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const findTab = async (port, target) => {
    const tabs = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page');
    const found = tabs.filter((t) => (target ? t.id === target || t.url.includes(target) : t.url !== 'about:blank'));
    if (found.length !== 1) {
        throw new Error(`record_frames: ${found.length} tabs match ${target || 'a page other than about:blank'}, pass target: the tab id or a part of its URL`);
    }
    return found[0].webSocketDebuggerUrl;
};

// Options: port and target, or ws (the tab's webSocketDebuggerUrl); dir; fps; maxSeconds, after which it stops by itself; maxWidth and maxHeight of a frame.
export async function attach({ port, target, ws, dir, fps = 4, maxSeconds = 30, maxWidth = 1280, maxHeight = 960 }) {
    if (!dir) throw new Error('record_frames: dir is required');
    const url = ws || (await findTab(port, target));
    mkdirSync(dir, { recursive: true });
    // A rerun replaces the frames of the run before it, and nothing else in the folder.
    for (const file of readdirSync(dir)) {
        if (/^frame-\d+\.png$/.test(file) || ['frames.json', 'video.mp4', 'video.part.mp4'].includes(file)) unlinkSync(join(dir, file));
    }
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve);
        socket.addEventListener('error', () => reject(new Error(`record_frames: cannot connect to ${url}`)));
    });
    let seq = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((resolve) => {
        const id = ++seq;
        pending.set(id, resolve);
        socket.send(JSON.stringify({ id, method, params }));
    });
    let width = maxWidth;
    let height = maxHeight;
    let latest = null;
    let received = 0;
    let shrinking = false;
    const startCast = () => send('Page.startScreencast', { format: 'png', maxWidth: width, maxHeight: height, everyNthFrame: 1 });
    // A frame over the limit restarts the screencast smaller, and the frame before it stays on screen meanwhile.
    const shrink = async () => {
        shrinking = true;
        width = Math.floor(width * 0.75);
        height = Math.floor(height * 0.75);
        await send('Page.stopScreencast');
        await startCast();
        shrinking = false;
    };
    socket.addEventListener('message', (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id && pending.has(msg.id)) {
            pending.get(msg.id)(msg);
            pending.delete(msg.id);
        }
        if (msg.method !== 'Page.screencastFrame') return;
        send('Page.screencastFrameAck', { sessionId: msg.params.sessionId });
        // A late frame of the larger screencast is dropped rather than shrinking twice.
        if (shrinking) return;
        const png = Buffer.from(msg.params.data, 'base64');
        if (png.length > MAX_BYTES) {
            void shrink();
            return;
        }
        latest = { png, id: ++received };
    });

    let count = 0;
    let written = null;
    let started = 0;
    let timer = null;
    let result = null;
    const sizes = [0, 0];
    const bytes = [];
    const limit = Math.floor(maxSeconds * fps);
    // Frame n shows the page at start + (n - 1) / fps, so a frame that comes late repeats the one before it.
    const tick = () => {
        const due = Math.min(limit, Math.floor(((Date.now() - started) * fps) / 1000) + 1);
        while (count < due && latest) {
            count++;
            const file = join(dir, frameName(count));
            if (written && written.id === latest.id) {
                linkSync(join(dir, frameName(written.n)), file);
            } else {
                writeFileSync(file, latest.png);
                written = { id: latest.id, n: count };
                const [w, h] = pngSize(latest.png);
                sizes[0] = Math.max(sizes[0], w);
                sizes[1] = Math.max(sizes[1], h);
                bytes.push(latest.png.length);
            }
        }
        if (count >= limit) {
            void stop();
            return;
        }
        timer = setTimeout(tick, Math.max(5, started + (count * 1000) / fps - Date.now()));
    };

    const start = async () => {
        await send('Page.enable');
        await startCast();
        for (let i = 0; i < 40 && !latest; i++) await sleep(50);
        if (!latest) {
            socket.close();
            throw new Error('record_frames: Chrome sent no screencast frame within 2 s');
        }
        started = Date.now();
        tick();
    };

    const stop = () => (result ??= (async () => {
        clearTimeout(timer);
        // A Chrome that died or hangs must not keep the driver waiting.
        await Promise.race([send('Page.stopScreencast').catch(() => {}), sleep(2000)]);
        socket.close();
        const info = { fps, width: sizes[0], height: sizes[1], count };
        writeFileSync(join(dir, 'frames.json'), JSON.stringify(info) + '\n');
        let video = null;
        if (count && hasFfmpeg()) {
            // H.264 in yuv420p needs an even width and height.
            const w = sizes[0] - (sizes[0] % 2);
            const h = sizes[1] - (sizes[1] % 2);
            const part = join(dir, 'video.part.mp4');
            const run = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(dir, 'frame-%04d.png'),
                '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=white`,
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', part], { encoding: 'utf8' });
            if (run.status === 0) {
                video = join(dir, 'video.mp4');
                renameSync(part, video);
            } else {
                if (existsSync(part)) unlinkSync(part);
                console.error(`record_frames: ffmpeg failed, no video: ${(run.stderr || String(run.error)).trim().split('\n').pop()}`);
            }
        }
        return {
            dir, ...info, video, videoBytes: video ? statSync(video).size : 0, pngFiles: bytes.length,
            pngBytes: bytes.length ? { min: Math.min(...bytes), max: Math.max(...bytes), total: bytes.reduce((a, b) => a + b, 0) } : null,
        };
    })());

    return { start, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const arg = (flag, fallback) => {
        const at = process.argv.indexOf(flag);
        return at > 0 ? process.argv[at + 1] : fallback;
    };
    const seconds = Number(arg('--seconds', 10));
    const recorder = await attach({
        port: Number(arg('--port')), target: arg('--target'), dir: arg('--dir'),
        fps: Number(arg('--fps', 4)), maxSeconds: seconds,
    });
    await recorder.start();
    await sleep(seconds * 1000 + 500);
    console.log(JSON.stringify(await recorder.stop()));
}
