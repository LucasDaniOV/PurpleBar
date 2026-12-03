# Demo video kit

A task is easiest to understand from a short captioned video, not from separate screenshots with red boxes.
The tools live in `<kit>/tools/video/`, where `<kit>` is the kit folder the todos settings name (`todos_config.py get kit`).
`<kit>/tools/video/film_example.mjs` is the example film script to copy.

## What the video shows

- An intro card: the task in one line, then "Part 1: today. Part 2: with the fix."
- Part 1 on the plain target branch, Part 2 on the task branch, the same records in both.
- One caption per step at the bottom of the screen, in plain words, at most two lines, with a short label.
- Every number in a caption is read from the screen while recording; a check fails the take when it differs.
- A summary card at the end.
- One to three minutes in total, real Odoo web client, real mouse and keyboard input.
- Headless Chrome only, never a visible window on the user's display.

## Files

- `cdp.mjs`: headless Chrome over CDP: `launch({port, profile})`, real clicks and typing, `caption(label, html)`, `card(html)`, highlight boxes, screencast recording into a raw folder with `timeline.json`.
  It starts `CHROME_BIN` when set, else the first of `google-chrome`, `google-chrome-stable`, `chromium` and `chromium-browser` on PATH.
  Chrome runs in the system time zone: set `TZ` before `node` when a demo needs another one.
- `film_example.mjs`: how a film script uses it, on a made-up story: demo ids from a setup script, `dry` and `record` modes, `check()` on every number before its caption, one `shots_<part>_record.json` per part.
  It reads the scratch database prefix from the todos settings, and runs off-camera Python through the `ODOO_SHELL` command.
- `encode.mjs`: `node encode.mjs <out_dir> <raw_part1> <raw_part2> --shots part1.json,part2.json --name <task>_video` writes `<name>.mp4`, `<name>.webm` and `<out_dir>/pane_frames`.
  `pane_frames` is what the review pane plays: 4 PNG frames a second from `frame-0001.png` on, at most 1024 pixels wide, with `frames.json` and the MP4 as `video.mp4`.
  The WebM and the pane frames come from `FFMPEG` when set, else Playwright's own ffmpeg in `~/.cache/ms-playwright`, else the ffmpeg on PATH.
  The MP4 comes from GStreamer's `x264enc` when it is installed, else from ffmpeg's `libx264`.
- `contact_sheet.py <frames_dir> <shots.json> <out.png>`: one sheet of the frames in shot order; look at it before calling the video done.
- `cuts_check.py <webm> <shots.json> <frames_dir> <out_dir>`: checks that no frame shows an old caption with new figures.
  It decodes the WebM with GStreamer when it has a VP8 decoder, else with ffmpeg.

## Fast path: ready-made databases

Installing Belgian payroll takes about ten minutes per database, so videos copy a ready-made one instead.

- `templates.sh <branch>` builds `<prefix>tpl_be_<branch>` (dots become underscores) with demo data and the Belgian payroll core.
  It calls `<kit>/tools/db/templates.sh <branch> be`, and `<kit>/docs/db.md` lists the modules.
  The template's stamp in `<state>/db/stamps/` says when and from which commits.
- `prepare.sh <task> <side> <odoo_dir> <enterprise_dir> <port> <modules> [branch]` copies it to `<prefix><task>_vid_<side>`, updates only the task's modules to that side's code, starts the server and waits until it answers: a minute or two per side.
  Its logs and the server pid go to `<notes>/task-<task>/video/logs/`.
- Prepare both sides at once (two calls in parallel), then film.
- When the template is missing or the stamp is more than three days old, run `templates.sh <branch>` in the background first; `<kit>/tools/db/test_db.sh` does that on its own.

`<prefix>` is the scratch database prefix of the settings, `<state>` its state folder and `<notes>` its notes folder.

## Steps

1. Prepare both sides with `prepare.sh`.
2. Write `setup_demo.py` for odoo-bin shell: the records the video needs, named plainly (never "Claude"), ids saved to `demo_ids.json`.
3. Copy `film_example.mjs` to `<notes>/task-<task>/video/film.mjs` and rewrite its steps; keep `check()` before each caption that shows a number.
4. Run Part 1 on the before server, `node film.mjs part1 dry`, then `record`; update the module with the fix, then Part 2 the same way.
5. Encode, build the contact sheet, run the cuts check, and look at a few frames.
6. In `review.json` proof media, put `<out_dir>/pane_frames` (not the `frames` folder of stills) as the first item, titled "Video: <what it shows>", so the review pane plays it like a video.
7. No web page and no artifact: the owner watches the video from the review pane.

## Needs

node 22 or newer, Google Chrome or Chromium, ffmpeg (or Playwright's copy), and Python with Pillow for the two checks.
GStreamer with `x264enc` and `vp8dec` is optional.
