"""Opt-in POSIX smoke test: real offline Pi CLI and TUI, isolated synthetic home."""
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
PI = ROOT / 'node_modules/.bin/pi'


def terminal(home, env, installed):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
    proc = subprocess.Popen([PI, '--offline', '--no-session', '-e', './check.mjs'],
                            cwd=home, env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)

    def expect(text, keys=b''):
        if keys:
            os.write(master, keys)
        output = b''
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline and proc.poll() is None:
            if select.select([master], [], [], 0.1)[0]:
                output += os.read(master, 65536)
                if text in output:
                    return
        raise AssertionError((text, re.sub(rb'\x1b\[[0-9;?]*[a-zA-Z]', b'', output)[-1200:]))

    try:
        expect(b'No models available')
        expect(b'CHECK_COMPLETE', b'/verify-smoke\r')
        result = json.loads((home / 'result.json').read_text())
        assert result == [True, installed, installed], result
        if installed:
            expect(b'Claude skills', b'/claude-skills\r')
            expect(b'Canonical name:', b'\r')
            expect(b'PREVIEW_ONLY', b'p')
            os.write(master, b'\x1b')
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        os.close(master)


with tempfile.TemporaryDirectory(prefix='cf-cli-') as tmp:
    home = Path(tmp).resolve()
    agent = home / '.pi/agent'
    env = {'HOME': str(home), 'PATH': os.environ['PATH'], 'PI_OFFLINE': '1',
           'PI_CODING_AGENT_DIR': str(agent), 'TERM': 'xterm-256color', 'LANG': 'C.UTF-8'}
    native = agent / 'skills/native/SKILL.md'
    original = home / '.claude/skills/example/SKILL.md'
    for path in (native, original):
        path.parent.mkdir(parents=True)
        path.write_text('---\ndescription: Fixture\n---\nPREVIEW_ONLY\n')
    (home / 'check.mjs').write_text('''
import { writeFileSync } from 'node:fs';
export default function(pi) {
  pi.registerCommand('verify-smoke', { handler: async (_, ctx) => {
    const names = pi.getCommands().map(c => c.name);
    writeFileSync('result.json', JSON.stringify([names.includes('skill:native'),
      names.includes('claude-skills'), pi.getActiveTools().includes('claude_skill')]));
    ctx.ui.notify('CHECK_COMPLETE', 'info');
  }});
}
''')
    for command in ('install', 'remove'):
        subprocess.run([PI, command, str(ROOT)], cwd=home, env=env, check=True, timeout=30)
        terminal(home, env, command == 'install')
        assert native.read_text() == original.read_text() == '---\ndescription: Fixture\n---\nPREVIEW_ONLY\n'
        assert list((agent / 'skills').iterdir()) == [native.parent]
        print('PASS', command)
