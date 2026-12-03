"""Tests of the kit's own tools: scratch-clean, the database scripts, odoo-browser and the video helpers.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Fake dropdb and psql commands stand in for PostgreSQL, so no test touches a database, a server or a browser.
"""
import ast
import json
import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BIN = os.path.join(ROOT, 'bin')
DB = os.path.join(ROOT, 'tools', 'db')
VIDEO = os.path.join(ROOT, 'tools', 'video')
SCRATCH_ROOT = f'/tmp/claude-{os.getuid()}'
NO_CONFIG = 'No todos config yet'
# node runs the video helpers, so its folder stays on the PATH of the tools.
NODE_DIR = f"{os.path.dirname(shutil.which('node'))}:" if shutil.which('node') else ''

# The fake commands write their arguments to the log the test names, and exit with the code it asks.
FAKE = '''#!/bin/sh
echo "$(basename "$0") $*" >> "$FAKE_LOG"
exit "${FAKE_EXIT:-0}"
'''


def scratch_base():
    """A folder under the scratch root, the only place where scratch-clean dir deletes anything."""
    tmp = os.path.realpath(os.environ.get('TMPDIR', ''))
    base = tmp if tmp.startswith(SCRATCH_ROOT + os.sep) else SCRATCH_ROOT
    os.makedirs(base, exist_ok=True)
    return base


def has_pillow():
    return subprocess.run(['python3', '-c', 'import PIL'], capture_output=True, check=False).returncode == 0


class KitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=scratch_base())
        self.dir = self.tmp.name
        for name in ('home', 'bin', 'data', 'state', 'notes', 'src'):
            os.makedirs(os.path.join(self.dir, name))
        for name in ('dropdb', 'psql', 'createdb'):
            path = os.path.join(self.dir, 'bin', name)
            with open(path, 'w', encoding='utf-8') as f:
                f.write(FAKE)
            os.chmod(path, 0o755)
        self.log = os.path.join(self.dir, 'fake.log')
        self.config = os.path.join(self.dir, 'config.json')

    def tearDown(self):
        self.tmp.cleanup()

    def settings(self, **values):
        base = {
            'login': 'jdoe', 'prefix': 'jdoe_', 'reposDir': self.path('src'), 'worktrees': self.path('src', 'worktrees'),
            'notesDir': self.path('notes'), 'stateDir': self.path('state'), 'venv': '', 'pythonPath': '',
        }
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({**base, **values}, f)

    def path(self, *parts):
        return os.path.join(self.dir, *parts)

    def env(self, **more):
        # The PATH holds no folder of the person's own tools, and TODOS_NO_HANDOFF keeps each kit tool from handing over to one.
        base = {
            'HOME': self.path('home'), 'PATH': f"{self.path('bin')}:{NODE_DIR}/usr/local/bin:/usr/bin:/bin", 'TODOS_NO_HANDOFF': '1',
            'TODOS_CONFIG': self.config, 'XDG_DATA_HOME': self.path('data'), 'FAKE_LOG': self.log, 'PYTHONDONTWRITEBYTECODE': '1',
        }
        return {key: value for key, value in {**base, **more}.items() if value is not None}

    def run_tool(self, *argv, **env):
        return subprocess.run(list(argv), env=self.env(**env), capture_output=True, text=True, check=False)

    def fake_calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding='utf-8') as f:
            return f.read().splitlines()


class ScratchCleanTest(KitTest):
    def clean(self, *args, **env):
        return self.run_tool(os.path.join(BIN, 'scratch-clean'), *args, **env)

    def test_db_needs_the_settings(self):
        done = self.clean('db', 'jdoe_1234567_iter')
        self.assertNotEqual(done.returncode, 0)
        self.assertIn(NO_CONFIG, done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_db_drops_a_scratch_database_and_its_filestore(self):
        self.settings()
        store = self.path('data', 'Odoo', 'filestore', 'jdoe_1234567_iter')
        os.makedirs(os.path.join(store, 'ab'))
        done = self.clean('db', 'jdoe_1234567_iter')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.fake_calls(), ['dropdb --if-exists jdoe_1234567_iter'])
        self.assertFalse(os.path.exists(store))
        self.assertIn('dropped jdoe_1234567_iter', done.stdout)

    def test_db_refuses_any_other_name(self):
        self.settings()
        for name in ('other_1234567_iter', 'jdoe_', 'jdoe_A1', 'jdoe_1 2', 'jdoe_1;x'):
            done = self.clean('db', name)
            self.assertNotEqual(done.returncode, 0, name)
            self.assertIn('only jdoe_* scratch databases', done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_db_keeps_the_filestore_when_dropdb_fails(self):
        self.settings()
        store = self.path('data', 'Odoo', 'filestore', 'jdoe_1_x')
        os.makedirs(store)
        done = self.clean('db', 'jdoe_1_x', FAKE_EXIT='1')
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('dropdb jdoe_1_x failed', done.stderr)
        self.assertTrue(os.path.isdir(store))

    def test_dir_deletes_only_inside_the_scratch_root(self):
        folder = self.path('scratch', 'deep')
        os.makedirs(folder)
        loose = self.path('scratch', 'file.txt')
        with open(loose, 'w', encoding='utf-8') as f:
            f.write('x')
        os.symlink('/nonexistent-outside', self.path('scratch', 'out'))
        done = self.clean('dir', folder, loose)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(os.path.exists(folder) or os.path.exists(loose))
        for outside in (self.path('scratch', 'out'), '/nonexistent-outside/x'):
            done = self.clean('dir', outside)
            self.assertNotEqual(done.returncode, 0, outside)
            self.assertIn('only files and folders inside', done.stderr)
        self.assertTrue(os.path.islink(self.path('scratch', 'out')))

    def test_usage(self):
        done = self.clean()
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('Usage', done.stderr)


class DatabaseScriptsTest(KitTest):
    def test_every_script_stops_without_the_settings(self):
        here = self.dir
        calls = [
            (os.path.join(DB, 'test_db.sh'), '1234567', 'iter', 'master', here, here, 'base'),
            (os.path.join(DB, 'templates.sh'), 'master', 'be'),
            (os.path.join(VIDEO, 'prepare.sh'), '1234567', 'before', here, here, '8786', 'base', 'master'),
            (os.path.join(VIDEO, 'templates.sh'), 'master'),
        ]
        for argv in calls:
            done = self.run_tool(*argv)
            self.assertEqual(done.returncode, 1, argv[0])
            self.assertIn('Stopped: no todos config yet', done.stderr, argv[0])
        self.assertEqual(self.fake_calls(), [])
        self.assertFalse(os.path.exists(self.path('state', 'db')))

    def test_templates_refuses_an_unknown_variant(self):
        self.settings()
        done = self.run_tool(os.path.join(DB, 'templates.sh'), 'master', 'weird')
        self.assertEqual(done.returncode, 1)
        self.assertIn('Stopped: unknown variant weird', done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_test_db_refuses_a_bad_name(self):
        self.settings()
        done = self.run_tool(os.path.join(DB, 'test_db.sh'), '12-34', 'iter', 'master', self.dir, self.dir, 'base')
        self.assertEqual(done.returncode, 1)
        self.assertIn('jdoe_12-34_iter is not a valid name', done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_names_and_state_come_from_the_settings(self):
        self.settings()
        line = f'source {os.path.join(DB, "lib.sh")}; tpl_name saas-19.4 be; tpl_name 20.0 nightly; echo "$DBTOOLS"; echo "$FS"'
        done = self.run_tool('bash', '-c', line)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.splitlines(), [
            'jdoe_tpl_be_saas_19_4', 'jdoe_tpl_nightly_20_0', self.path('state', 'db'), self.path('data', 'Odoo', 'filestore'),
        ])
        for name in ('locks', 'logs', 'stamps'):
            self.assertTrue(os.path.isdir(self.path('state', 'db', name)), name)

    def test_odoo_env_takes_the_virtualenv_and_the_extra_path(self):
        os.makedirs(self.path('venv', 'bin'))
        with open(self.path('venv', 'bin', 'activate'), 'w', encoding='utf-8') as f:
            f.write('export FAKE_VENV=on\n')
        self.settings(venv=self.path('venv'), pythonPath=self.path('pydeps'))
        line = f'source {os.path.join(DB, "lib.sh")}; odoo_env; echo "${{FAKE_VENV:-off}}|$PYTHONPATH"'
        done = self.run_tool('bash', '-c', line)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.strip(), f"on|{self.path('pydeps')}")
        self.settings()
        done = self.run_tool('bash', '-c', line)
        self.assertEqual(done.stdout.strip(), 'off|')


class BrowserTest(KitTest):
    def test_odoo_browser_says_how_to_install_agent_browser(self):
        if shutil.which('agent-browser', path='/usr/bin:/bin'):
            self.skipTest('agent-browser is installed system-wide')
        done = self.run_tool(os.path.join(BIN, 'odoo-browser'), 'tab', 'list', PATH=f"{self.path('bin')}:/usr/bin:/bin")
        self.assertEqual(done.returncode, 1)
        self.assertIn('npm install --prefix ~/.local/share/agent-browser agent-browser', done.stderr)


class HandoffTest(KitTest):
    """A kit tool hands the call to a tool of the same name further on PATH, the person's own, and runs itself otherwise."""

    def own(self, name, target=None):
        folder = self.path('own')
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name)
        if target:
            os.symlink(target, path)
        else:
            with open(path, 'w', encoding='utf-8') as f:
                f.write('#!/bin/sh\necho "own $(basename "$0") $* handoff=$TODOS_NO_HANDOFF" >> "$FAKE_LOG"\n')
            os.chmod(path, 0o755)
        return f"{self.path('bin')}:{folder}:/usr/bin:/bin"

    def test_scratch_clean_hands_over_to_the_persons_own(self):
        done = self.run_tool(os.path.join(BIN, 'scratch-clean'), 'dir', '/nowhere', PATH=self.own('scratch-clean'), TODOS_NO_HANDOFF=None)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.fake_calls(), ['own scratch-clean dir /nowhere handoff=1'])
        self.assertNotIn('refusing', done.stderr)

    def test_scratch_clean_runs_itself_without_another_one(self):
        done = self.run_tool(os.path.join(BIN, 'scratch-clean'), 'dir', '/nowhere', PATH=f"{self.path('bin')}:/usr/bin:/bin", TODOS_NO_HANDOFF=None)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("refusing '/nowhere'", done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_a_link_to_the_kit_tool_is_no_other_tool(self):
        path = self.own('scratch-clean', target=os.path.join(BIN, 'scratch-clean'))
        done = self.run_tool(os.path.join(BIN, 'scratch-clean'), 'dir', '/nowhere', PATH=path, TODOS_NO_HANDOFF=None)
        self.assertIn("refusing '/nowhere'", done.stderr)
        self.assertEqual(self.fake_calls(), [])

    def test_odoo_browser_hands_over_to_the_persons_own(self):
        done = self.run_tool(os.path.join(BIN, 'odoo-browser'), 'tab', 'list', PATH=self.own('odoo-browser'), TODOS_NO_HANDOFF=None)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.fake_calls(), ['own odoo-browser tab list handoff=1'])

    def test_odoo_browser_login_hands_over_to_the_persons_own(self):
        # A fake Chrome stands in, so a kit tool that failed to hand over still opens no window.
        chrome = self.path('bin', 'fake-chrome')
        with open(chrome, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\necho "kit chrome $*" >> "$FAKE_LOG"\n')
        os.chmod(chrome, 0o755)
        done = self.run_tool(os.path.join(BIN, 'odoo-browser-login'), PATH=self.own('odoo-browser-login'), TODOS_NO_HANDOFF=None, CHROME_BIN=chrome)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.fake_calls(), ['own odoo-browser-login  handoff=1'])


@unittest.skipUnless(has_pillow(), 'Pillow is not installed')
class VideoTest(KitTest):
    def picture(self, path, color, size=(64, 48), kind='PNG'):
        script = f'from PIL import Image; Image.new("RGB", {size!r}, {color!r}).save({path!r}, {kind!r})'
        subprocess.run(['python3', '-c', script], check=True)

    def test_contact_sheet_shows_the_frames_in_shot_order(self):
        frames = self.path('frames')
        os.makedirs(frames)
        self.picture(os.path.join(frames, 'frame_01.png'), (200, 0, 0))
        self.picture(os.path.join(frames, 'frame_02.png'), (0, 0, 200))
        shots = self.path('shots.json')
        with open(shots, 'w', encoding='utf-8') as f:
            json.dump([{'id': '01', 'label': 'one', 'start': 0.0}, {'id': '02', 'label': 'two', 'start': 1.5}, {'id': '03', 'label': 'gone', 'start': 3}], f)
        out = self.path('sheet.png')
        done = self.run_tool('python3', '-B', os.path.join(VIDEO, 'contact_sheet.py'), frames, shots, out)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(out, 'rb') as f:
            self.assertEqual(f.read(8), b'\x89PNG\r\n\x1a\n')

    @unittest.skipUnless(shutil.which('node') and shutil.which('ffmpeg'), 'node or ffmpeg is missing')
    def test_encode_writes_webm_mp4_and_pane_frames(self):
        raw = self.path('raw')
        os.makedirs(raw)
        for index, color in enumerate(((200, 0, 0), (0, 200, 0), (0, 0, 200))):
            self.picture(os.path.join(raw, f'f{index:06d}.jpg'), color, size=(2048, 96), kind='JPEG')
        with open(os.path.join(raw, 'timeline.json'), 'w', encoding='utf-8') as f:
            json.dump({'fps': 5, 'timeline': [0, 0, 1, 1, 2, 2, 0, 0, 1, 1], 'marks': [{'id': 'a', 't': 0.4}]}, f)
        # A gst-inspect-1.0 that finds nothing sends the MP4 through ffmpeg's libx264, the path of a machine without GStreamer.
        with open(self.path('bin', 'gst-inspect-1.0'), 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\nexit 1\n')
        os.chmod(self.path('bin', 'gst-inspect-1.0'), 0o755)
        out = self.path('out')
        done = self.run_tool('node', os.path.join(VIDEO, 'encode.mjs'), out, raw, '--name', 'demo', FFMPEG=shutil.which('ffmpeg'))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertGreater(os.path.getsize(os.path.join(out, 'demo.webm')), 0)
        self.assertNotIn('failed', done.stdout)
        self.assertGreater(os.path.getsize(os.path.join(out, 'demo.mp4')), 0)
        with open(os.path.join(out, 'marks.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f), [{'id': 'a', 't': 0.4, 'part': 1}])
        pane = os.path.join(out, 'pane_frames')
        with open(os.path.join(pane, 'frames.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f), {'fps': 4, 'width': 1024, 'height': 48, 'count': 8})
        self.assertEqual(sorted(os.listdir(pane)), [f'frame-{n:04d}.png' for n in range(1, 9)] + ['frames.json', 'video.mp4'])
        pngs = []
        for n in range(1, 9):
            with open(os.path.join(pane, f'frame-{n:04d}.png'), 'rb') as f:
                pngs.append(f.read())
        # At 4 frames a second, frame n shows tick (n - 1) * 5 // 4: red, red, green, green, blue, red, red, green.
        self.assertEqual([pngs.index(png) for png in pngs], [0, 0, 2, 2, 4, 0, 0, 2])


class SyntaxTest(unittest.TestCase):
    SHELL = [os.path.join(DB, 'lib.sh'), os.path.join(DB, 'templates.sh'), os.path.join(DB, 'test_db.sh'),
             os.path.join(VIDEO, 'prepare.sh'), os.path.join(VIDEO, 'templates.sh'),
             os.path.join(BIN, 'odoo-browser'), os.path.join(BIN, 'odoo-browser-login')]
    NODE = [os.path.join(VIDEO, name) for name in ('cdp.mjs', 'encode.mjs', 'film_example.mjs')] + [
        os.path.join(ROOT, 'tools', 'handover_step.mjs'), os.path.join(ROOT, 'skills', 'run-odoo-enterprise', 'driver.mjs')]
    PYTHON = [os.path.join(BIN, 'scratch-clean'), os.path.join(VIDEO, 'contact_sheet.py'), os.path.join(VIDEO, 'cuts_check.py')]
    RUN = [os.path.join(BIN, name) for name in ('scratch-clean', 'odoo-browser', 'odoo-browser-login')] + [
        os.path.join(DB, 'templates.sh'), os.path.join(DB, 'test_db.sh'), os.path.join(VIDEO, 'prepare.sh'), os.path.join(VIDEO, 'templates.sh')]

    def test_shell_scripts_parse(self):
        for path in self.SHELL:
            done = subprocess.run(['bash', '-n', path], capture_output=True, text=True, check=False)
            self.assertEqual(done.returncode, 0, f'{path}: {done.stderr}')

    @unittest.skipUnless(shutil.which('node'), 'node is missing')
    def test_node_scripts_parse(self):
        for path in self.NODE:
            done = subprocess.run(['node', '--check', path], capture_output=True, text=True, check=False)
            self.assertEqual(done.returncode, 0, f'{path}: {done.stderr}')

    def test_python_tools_parse(self):
        for path in self.PYTHON:
            with open(path, encoding='utf-8') as f:
                ast.parse(f.read(), path)

    def test_tools_are_executable(self):
        for path in self.RUN:
            self.assertTrue(os.access(path, os.X_OK), path)


if __name__ == '__main__':
    unittest.main()
