import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

// Include empty directories and link targets without following any new symlinks.
async function snapshot(root) {
  const tree = new Map();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) tree.set(entry.name, await snapshot(path));
    else if (entry.isSymbolicLink()) tree.set(entry.name, { link: await readlink(path) });
    else {
      assert.ok(entry.isFile(), path);
      tree.set(entry.name, await readFile(path));
    }
  }
  return tree;
}

// Exercise the extension handlers directly: SDK startup, providers and native
// resource discovery should not need exemptions from the side-effect checks.
test('Claude Compat leaves Claude, project and Pi trees untouched and stays offline', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'pi-claude-compat-effects-'));
  const cwd = join(home, 'workspace');
  const config = join(home, '.claude');
  const agentDir = join(home, '.pi', 'agent');
  const original = process.cwd();
  t.after(async () => {
    process.chdir(original);
    await rm(home, { recursive: true, force: true });
  });
  for (const key of Object.keys(process.env)) if (key !== 'PATH') delete process.env[key];
  Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: agentDir, CLAUDE_CONFIG_DIR: config });
  async function fixture(path, body) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }
  await fixture(join(agentDir, 'skills/native/SKILL.md'), 'native Pi skill');
  await fixture(join(cwd, '.pi/skills/local/SKILL.md'), 'local Pi skill');
  await fixture(join(cwd, '.claude/skills/project/SKILL.md'), 'Project: $ARGUMENTS');
  await fixture(join(config, 'settings.json'), '{}');
  await fixture(join(config, 'skills/demo/SKILL.md'), '---\ndescription: Demo fixture\n---\nDemo: $ARGUMENTS');
  await fixture(join(config, 'skills/demo/scripts/example.sh'), 'echo unused');
  const sync = join(config, 'skills/synced/account');
  await fixture(join(sync, '.last-complete-round'), 'done');
  await fixture(join(sync, 'manifest.json'), JSON.stringify({ skills: [{ name: 'pdf', source: 'anthropic' }] }));
  await fixture(join(sync, 'pdf/SKILL.md'), 'Synced: $ARGUMENTS');
  process.chdir(cwd);
  const before = await snapshot(home);
  const calls = [];
  function forbid(target, method) {
    t.mock.method(target, method, () => {
      calls.push(method); // Discovery and invocation can catch errors internally.
      throw new Error(`Unexpected ${method}`);
    });
  }
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    forbid(childProcess, method);
  }
  forbid(globalThis, 'fetch');
  forbid(net.Socket.prototype, 'connect');
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  async function unchanged(phase) {
    assert.deepEqual(calls, [], phase);
    assert.deepEqual(await snapshot(home), before, phase);
  }

  const { default: claudeCompat } = await import('../src/index.ts');
  const { getKeybindings } = await import('@earendil-works/pi-tui');
  const handlers = new Map();
  let inspect, tool;
  claudeCompat({
    on: (name, handler) => handlers.set(name, handler),
    registerCommand: (_name, command) => { inspect = command.handler; },
    registerTool: definition => { tool = definition; },
    getCommands: () => [],
  });
  const keys = ['/', '\r', 'p', '\x1b', '\x1b', '\x1b'];
  const frames = [];
  let trusted = true;
  const ctx = {
    cwd, mode: 'tui', isProjectTrusted: () => trusted,
    ui: {
      addAutocompleteProvider() {},
      input: async () => 'Demo fixture',
      async custom(factory) {
        let action;
        const view = factory({ terminal: { rows: 30 } }, { fg: (_, text) => text }, getKeybindings(), key => { action = key; });
        frames.push(view.render(90).join('\n'));
        assert.ok(keys.length);
        view.handleInput(keys.shift());
        return action;
      },
    },
  };
  const input = () => handlers.get('input')({ source: 'interactive', text: '/skill:project example' }, ctx);
  await handlers.get('session_start')({}, ctx);
  await unchanged('discovery');
  await inspect('', ctx);
  assert.deepEqual(keys, []);
  assert.match(frames.join('\n'), /Demo: \$ARGUMENTS/);
  await unchanged('inspection and preview');
  const prepared = await input();
  assert.equal(prepared.action, 'transform');
  assert.match(prepared.text, /Project: example/);
  const result = await tool.execute('id', { name: 'pdf', args: 'report' }, undefined, undefined, ctx);
  assert.match(result.content[0].text, /Synced: report/);
  await unchanged('user and agent invocation preparation');
  await handlers.get('session_shutdown')({ reason: 'reload' }, ctx);
  trusted = false;
  await handlers.get('session_start')({}, ctx);
  assert.equal((await input()).action, 'continue');
  const personal = await handlers.get('input')({ source: 'interactive', text: '/skill:demo retained' }, ctx);
  assert.match(personal.text, /Demo: retained/);
  await unchanged('untrusted reload');
});
