# Sheets of the WebM frames in the 2.5 s before each in-recording cut, labelled with which caption is on screen.
# Usage is python cuts_check.py <webm> <shots_record.json> <frames_dir> <out_dir>.
import json
import os
import shutil
import subprocess
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

WEBM, SHOTS, FRAMES, OUT = sys.argv[1:5]
W, H, FPS = 1280, 800, 15
os.makedirs(OUT, exist_ok=True)
shots = json.load(open(SHOTS))
ids = [s['id'] for s in shots]
cuts = [s['id'] for s in shots if s.get('cut') and ids.index(s['id']) > 0]
want = {}
for cid in cuts:
    s = shots[ids.index(cid)]
    prev = shots[ids.index(cid) - 1]
    end = round(s['start'] * FPS) + 3
    for n in range(max(0, end - 40), end + 1, 3):
        want[n] = (cid, prev['id'])
# GStreamer decodes the WebM when it has a VP8 decoder, else ffmpeg does, both into raw RGB frames.
if shutil.which('gst-inspect-1.0') and subprocess.run(['gst-inspect-1.0', 'vp8dec'], capture_output=True, check=False).returncode == 0:
    decode = ['gst-launch-1.0', '-q', 'filesrc', 'location=' + WEBM, '!', 'matroskademux', '!', 'vp8dec', '!',
              'videoconvert', '!', 'video/x-raw,format=RGB', '!', 'fdsink', 'fd=1']
else:
    decode = [os.environ.get('FFMPEG') or 'ffmpeg', '-v', 'error', '-i', WEBM, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
proc = subprocess.Popen(decode, stdout=subprocess.PIPE)
frames, n = {}, 0
while True:
    buf = proc.stdout.read(W * H * 3)
    if len(buf) < W * H * 3:
        break
    if n in want:
        frames[n] = Image.frombytes('RGB', (W, H), buf)
    n += 1


def capdiff(a, b):
    return sum(ImageStat.Stat(ImageChops.difference(a.crop((150, 705, 1275, 795)), b.crop((150, 705, 1275, 795)))).mean) / 3


# DejaVu sits there on Debian and Ubuntu; elsewhere Pillow's own font labels the frames.
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 15)
except OSError:
    font = ImageFont.load_default()
tw, th = 384, 240
for cid in cuts:
    idxs = sorted(k for k, v in want.items() if v[0] == cid)
    prev_id = want[idxs[0]][1]
    ref_prev = Image.open('%s/frame_%s.png' % (FRAMES, prev_id)).convert('RGB')
    ref_next = Image.open('%s/frame_%s.png' % (FRAMES, cid)).convert('RGB')
    cols = 5
    sheet = Image.new('RGB', (cols * tw, ((len(idxs) + cols - 1) // cols) * th), 'white')
    d = ImageDraw.Draw(sheet)
    labels = []
    for i, k in enumerate(idxs):
        im = frames[k]
        dp, dn = capdiff(im, ref_prev), capdiff(im, ref_next)
        cap = (prev_id if dp < dn else cid) if min(dp, dn) < 6 else 'other'
        labels.append(cap)
        x, y = (i % cols) * tw, (i // cols) * th
        sheet.paste(im.resize((tw - 4, th - 4)), (x + 2, y + 2))
        d.rectangle([x + 2, y + 2, x + 190, y + 22], fill='#b91c1c')
        d.text((x + 6, y + 4), '%.2fs cap=%s' % (k / FPS, cap), fill='white', font=font)
    sheet.save('%s/cut_%s.png' % (OUT, cid))
    print('cut into', cid, 'from', prev_id, ' '.join('%.2f:%s' % (k / FPS, c) for k, c in zip(idxs, labels)))
