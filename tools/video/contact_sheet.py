# Builds the contact sheet of the review frames, in shot order, with each frame's id and start time.
# Usage is python contact_sheet.py <frames_dir> <shots_record.json> <out_png>.
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FRAMES, SHOTS, OUT = sys.argv[1:4]
shots = [s for s in json.load(open(SHOTS)) if os.path.exists(os.path.join(FRAMES, 'frame_%s.png' % s['id']))]
tw, th, cols = 480, 300, 4
rows = (len(shots) + cols - 1) // cols
# DejaVu sits there on Debian and Ubuntu; elsewhere Pillow's own font labels the frames.
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 18)
except OSError:
    font = ImageFont.load_default()
sheet = Image.new('RGB', (cols * tw, rows * th), 'white')
d = ImageDraw.Draw(sheet)
for i, s in enumerate(shots):
    im = Image.open(os.path.join(FRAMES, 'frame_%s.png' % s['id'])).convert('RGB').resize((tw - 6, th - 6))
    x, y = (i % cols) * tw, (i // cols) * th
    sheet.paste(im, (x + 3, y + 3))
    t = s['start']
    label = '%s  %d:%05.2f' % (s['id'], t // 60, t % 60)
    d.rectangle([x + 3, y + 3, x + 130, y + 27], fill='#b91c1c')
    d.text((x + 8, y + 5), label, fill='white', font=font)
sheet.save(OUT)
print(len(shots), 'frames on', OUT)
