"""Tests of tools/logo.mjs, which draws the picture at the head of the todos list.

Run: python3 -m unittest discover -s tests/python, from the repo root.
TMPDIR points into the test folder, so each test sees that no Chrome profile stays behind.
"""
import os
import shutil
import signal
import struct
import subprocess
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, 'tools', 'logo.mjs')
NODE = shutil.which('node')
CHROME = next(filter(None, map(shutil.which, ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'))), None)


@unittest.skipUnless(NODE, 'node is not installed')
class LogoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = os.path.join(self.tmp.name, 'out')
        self.temp = os.path.join(self.tmp.name, 'tmp')
        os.makedirs(self.out)
        os.makedirs(self.temp)
        # A Chrome that writes its pid beside itself, sends the draw a SIGTERM as a kill from outside would, then sleeps in that same process.
        self.chrome = os.path.join(self.tmp.name, 'chrome')
        with open(self.chrome, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\necho $$ > "$0.pid"\nkill -TERM $PPID\nexec sleep 30\n')
        os.chmod(self.chrome, 0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def draw(self, *flags, **env):
        argv = [NODE, *flags, SCRIPT, 'jdoe', os.path.join(self.out, 'logo.png')]
        return subprocess.run(argv, env={**os.environ, 'TMPDIR': self.temp, **env}, capture_output=True, text=True, timeout=60, check=False)

    def test_without_chrome_no_file_is_left(self):
        result = self.draw(CHROME_BIN=os.path.join(self.tmp.name, 'no-chrome'))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((os.listdir(self.out), os.listdir(self.temp)), ([], []))

    def test_an_older_node_starts_no_chrome(self):
        result = self.draw('--no-experimental-websocket', CHROME_BIN=self.chrome)
        self.assertIn('needs node 22 or newer', result.stderr)
        self.assertFalse(os.path.exists(f'{self.chrome}.pid'), 'Chrome started')
        self.assertEqual((os.listdir(self.out), os.listdir(self.temp)), ([], []))

    def test_a_sigterm_to_the_draw_stops_its_chrome(self):
        result = self.draw(CHROME_BIN=self.chrome)
        self.assertNotEqual(result.returncode, 0)
        with open(f'{self.chrome}.pid', encoding='utf-8') as f:
            pid = int(f.read())
        for _ in range(50):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.1)
        else:
            os.kill(pid, signal.SIGKILL)
            self.fail('Chrome still runs after the draw')
        self.assertEqual((os.listdir(self.out), os.listdir(self.temp)), ([], []))

    @unittest.skipUnless(CHROME, 'Chrome is not installed')
    def test_a_drawing(self):
        result = self.draw()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((os.listdir(self.out), os.listdir(self.temp)), (['logo.png'], []))
        with open(os.path.join(self.out, 'logo.png'), 'rb') as f:
            png = f.read()
        self.assertEqual(png[:8], b'\x89PNG\r\n\x1a\n')
        width, height, depth, kind = struct.unpack('>IIBB', png[16:26])
        # The logo, the bar and the four capitals of JDOE stand about six and a half times as wide as high.
        self.assertTrue(5.5 < width / height < 7.5, (width, height))
        # Chrome writes an alpha channel only over a clear background.
        self.assertEqual((depth, kind), (8, 6), 'no clear background')


if __name__ == '__main__':
    unittest.main()
