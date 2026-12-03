// Encodes the recorded takes: constant-rate frame sequences -> WebM (VP8, ffmpeg) and MP4 (H.264, GStreamer x264enc, else ffmpeg's libx264).
// It also writes pane_frames/, the PNG frames the review pane plays, in the format of docs/review_schema.md.
// Part 1 and Part 2 are separate takes; their timelines are concatenated in the order given.
// The ffmpeg of the WebM and of the pane frames is FFMPEG when set, else Playwright's own copy when there is one, else the ffmpeg on PATH.
// Usage: node encode.mjs <out_dir> <raw_dir_part1> [<raw_dir_part2> ...] [--shots a.json,b.json] [--logs a.log,b.log] [--kbps 600] [--name <file name without extension>].
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, rmSync, linkSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const [OUT, ...RAWS] = positional;
const SHOTS = (opt('--shots', '') || '').split(',').filter(Boolean);
const LOGS = (opt('--logs', '') || '').split(',').filter(Boolean);
const KBPS = opt('--kbps', '600');
// The newest ffmpeg Playwright downloaded, or an empty string.
const playwrightFfmpeg = () => {
    const root = process.env.PLAYWRIGHT_BROWSERS_PATH || `${process.env.HOME || homedir()}/.cache/ms-playwright`;
    let names = [];
    try { names = readdirSync(root).filter((n) => /^ffmpeg-\d+$/.test(n)); } catch { names = []; }
    return names.sort((a, b) => Number(b.slice(7)) - Number(a.slice(7))).map((n) => `${root}/${n}/ffmpeg-linux`).find((p) => existsSync(p)) || '';
};
const FFMPEG = process.env.FFMPEG || playwrightFfmpeg() || 'ffmpeg';
mkdirSync(OUT, { recursive: true });
const NAME = opt('--name', 'demo_video');
const webm = `${OUT}/${NAME}.webm`;
const mp4 = `${OUT}/${NAME}.mp4`;

// One global timeline: [raw dir index, frame index] per tick, marks and shots shifted by the parts before them.
let fps = null;
const timeline = [], marks = [], shots = [];
let offset = 0;
RAWS.forEach((raw, k) => {
    const t = JSON.parse(readFileSync(`${raw}/timeline.json`, 'utf8'));
    if (fps === null) fps = t.fps;
    if (t.fps !== fps) throw new Error('fps differ between takes');
    for (const idx of t.timeline) timeline.push([k, idx]);
    for (const m of t.marks) marks.push({ ...m, t: +(m.t + offset).toFixed(2), part: k + 1 });
    if (SHOTS[k] && existsSync(SHOTS[k])) {
        for (const sh of JSON.parse(readFileSync(SHOTS[k], 'utf8'))) shots.push({ ...sh, start: +(sh.start + offset).toFixed(2), part: k + 1 });
    }
    console.log('take', k + 1, raw, 'ticks', t.timeline.length, 'seconds', (t.timeline.length / fps).toFixed(1), 'offset', offset.toFixed(2));
    offset += t.timeline.length / fps;
});
const frame = ([k, i]) => `${RAWS[k]}/f${String(i).padStart(6, '0')}.jpg`;
console.log('total ticks', timeline.length, 'fps', fps, 'seconds', (timeline.length / fps).toFixed(1), 'unique frames', new Set(timeline.map((x) => x.join(':'))).size);

// Pipes the JPEG of each tick into ffmpeg at the given rate, with the given output arguments.
const pipeTicks = (ticks, rate, output) => new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(rate), '-i', 'pipe:0',
        ...output], { stdio: ['pipe', 'inherit', 'inherit'] });
    ff.on('error', (e) => reject(new Error(`${FFMPEG} did not start (${e.message}): install ffmpeg, or set FFMPEG to one`)));
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg exit ' + code))));
    (async () => {
        for (const tick of ticks) {
            if (!ff.stdin.write(readFileSync(frame(tick)))) await new Promise((r) => ff.stdin.once('drain', r));
        }
        ff.stdin.end();
    })();
});

// WebM: the JPEG of every tick.
await pipeTicks(timeline, fps, ['-c:v', 'libvpx', '-b:v', `${KBPS}k`, '-crf', '8', '-qmin', '2', '-qmax', '40', '-deadline', 'good', '-cpu-used', '0',
    '-g', String(fps * 10), '-pix_fmt', 'yuv420p', '-an', webm]);
console.log('webm', webm, statSync(webm).size);

// MP4: the same constant-rate sequence as hard links, read by GStreamer's x264enc when it is there, else by ffmpeg's libx264.
// Playwright's ffmpeg has no libx264, so this one is FFMPEG when set, else the ffmpeg on PATH.
const SEQ = `${OUT}/.seq`;
rmSync(SEQ, { recursive: true, force: true });
mkdirSync(SEQ);
timeline.forEach((tick, n) => linkSync(frame(tick), `${SEQ}/${String(n).padStart(6, '0')}.jpg`));
const GST = spawnSync('gst-inspect-1.0', ['x264enc'], { stdio: 'ignore' }).status === 0;
const enc = GST
    ? spawnSync('gst-launch-1.0', ['-q', 'multifilesrc', `location=${SEQ}/%06d.jpg`, 'index=0', `caps=image/jpeg,framerate=${fps}/1`,
        '!', 'jpegdec', '!', 'videoconvert', '!', 'video/x-raw,format=I420', '!',
        'x264enc', 'pass=qual', 'quantizer=20', 'speed-preset=slow', 'tune=stillimage', `key-int-max=${fps * 10}`, '!',
        'video/x-h264,profile=high', '!', 'mp4mux', 'faststart=true', '!', 'filesink', `location=${mp4}`], { encoding: 'utf8' })
    : spawnSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(fps), '-i', `${SEQ}/%06d.jpg`,
        '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-tune', 'stillimage', '-g', String(fps * 10), '-pix_fmt', 'yuv420p',
        '-profile:v', 'high', '-movflags', '+faststart', '-an', mp4], { encoding: 'utf8' });
if (enc.status !== 0) console.log(GST ? 'gst failed' : 'ffmpeg mp4 failed', enc.status, (enc.stderr || String(enc.error || '')).slice(0, 2000));
else console.log('mp4', mp4, statSync(mp4).size);
rmSync(SEQ, { recursive: true, force: true });
writeFileSync(`${OUT}/marks.json`, JSON.stringify(marks, null, 1));
if (shots.length) writeFileSync(`${OUT}/shots_record.json`, JSON.stringify(shots, null, 1));
if (LOGS.length) writeFileSync(`${OUT}/film_record.log`, LOGS.filter(existsSync).map((l) => readFileSync(l, 'utf8')).join('\n'));
console.log('shots', shots.length, 'marks', marks.length);

// pane_frames/ is what the review pane plays: 4 PNG frames a second, at most 1024 pixels wide, and the MP4 as video.mp4 for the desktop player.
// A rerun replaces the whole folder.
const PANE = `${OUT}/pane_frames`;
const PANE_FPS = 4;
rmSync(PANE, { recursive: true, force: true });
mkdirSync(PANE);
// Frame n + 1 shows the tick of the timeline at n / PANE_FPS seconds.
const paneTicks = Array.from({ length: Math.max(1, Math.floor((timeline.length * PANE_FPS) / fps)) }, (_, n) => timeline[Math.floor((n * fps) / PANE_FPS)]);
await pipeTicks(paneTicks, PANE_FPS, ['-vf', "scale='min(1024,iw)':-1", `${PANE}/frame-%04d.png`]);
const count = readdirSync(PANE).length;
// A PNG header holds the width and the height as big-endian numbers at bytes 16 and 20.
const first = readFileSync(`${PANE}/frame-0001.png`);
writeFileSync(`${PANE}/frames.json`, JSON.stringify({ fps: PANE_FPS, width: first.readUInt32BE(16), height: first.readUInt32BE(20), count }) + '\n');
if (enc.status === 0) linkSync(mp4, `${PANE}/video.mp4`);
console.log('pane frames', PANE, count);
