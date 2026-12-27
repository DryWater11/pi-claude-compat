import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { discover } from '../src/discovery.ts';
import { buildRegistry } from '../src/registry.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cf-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const cwd = join(home, 'repo');
  const config = join(home, '.claude');
  const local = join(cwd, '.claude');
  const options = { home, cwd, trusted: true };
  await mkdir(cwd, { recursive: true });
  async function file(path: string, data: string | object) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data));
  }
  function skill(base: string, name: string, content = '---\ndescription: synthetic\n---\nDo not retain this body') {
    return file(join(base, 'skills', name, 'SKILL.md'), content);
  }
  async function account(id: string) {
    const dir = join(config, 'skills/synced', id);
    await file(join(dir, 'manifest.json'), { skills: [{ name: 'pdf', source: 'anthropic' }] });
    await skill(config, `synced/${id}/pdf`);
    await skill(config, `synced/${id}/obsolete`);
    return dir;
  }
  return { home, cwd, config, local, file, skill, account, options };
}

test('missing Claude installation is empty', async t => {
  const { options } = await fixture(t);
  assert.deepEqual(await discover(options), { candidates: [], layers: [], diagnostics: [] });
});

test('only home launches see home-local overrides; no duplicate home skills', async t => {
  const { config, home, local, file, skill, options } = await fixture(t);
  await skill(config, 'demo');
  await file(join(config, 'settings.json'), {
    skillOverrides: { demo: 'on' }, env: { SECRET: 'private' },
    permissions: { deny: ['Skill(demo *)', 'Read(private)'], ask: ['Skill'] },
  });
  await file(join(config, 'settings.local.json'), { skillOverrides: { demo: 'off' } });
  await file(join(local, 'settings.json'), { skillOverrides: { demo: 'name-only' } });
  await file(join(local, 'settings.local.json'), { skillOverrides: { demo: 'user-invocable-only' } });
  const here = await discover(options);
  assert.deepEqual(here.layers.map(l => l.values.skillOverrides), [
    { demo: 'on' }, { demo: 'name-only' }, { demo: 'user-invocable-only' },
  ]);
  assert.deepEqual(here.layers[0].values.permissions, { deny: ['Skill(demo *)'], ask: ['Skill'] });
  assert.doesNotMatch(JSON.stringify(here), /private|Do not retain/);
  const atHome = await discover({ ...options, cwd: home });
  assert.deepEqual(atHome.layers.map(l => l.values.skillOverrides), [{ demo: 'on' }, { demo: 'off' }]);
  assert.equal(atHome.candidates.length, 1);
});

test('untrusted projects cannot contribute skills or corrupt settings', async t => {
  const { config, local, file, skill, options } = await fixture(t);
  await skill(config, 'personal');
  await skill(local, 'project');
  await file(join(local, 'settings.local.json'), '{bad json');
  const result = await discover({ ...options, trusted: false });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.candidates.map(s => s.name), ['personal']);
  const trusted = await discover(options);
  assert.equal(trusted.candidates.length, 0);
  assert.match(trusted.diagnostics[0], /Invalid JSON/);
});

test('worktree boundary, duplicate names and nested scopes; never scan siblings', async t => {
  const { cwd, local, config, file, skill, options } = await fixture(t);
  await file(join(cwd, '.git'), 'gitdir: elsewhere');
  await skill(config, 'review');
  await skill(local, 'review');
  await skill(join(cwd, 'a/.claude'), 'review');
  await skill(join(cwd, 'b/.claude'), 'sibling');
  const result = await discover({ ...options, cwd: join(cwd, 'a') });
  assert.deepEqual(result.candidates.map(s => s.origin), [
    { kind: 'personal' }, { kind: 'project', relativeDir: '' }, { kind: 'project', relativeDir: 'a' },
  ]);
});

test('registry blocks shell expansion without retaining bodies; permission rules survive discovery', async t => {
  const { config, file, skill, options } = await fixture(t);
  await skill(config, 'inline', '---\nname: inline\n---\nStatus: !`example`');
  await skill(config, 'block', '```!\nexample\n```');
  await skill(config, 'normal', '```sh\nexample\n```\nShows `#VALUE!`. KEY=!`example`');
  await file(join(config, 'settings.json'), { permissions: { ask: [' Skill(normal *) '] } });
  const result = await discover(options);
  assert.doesNotMatch(JSON.stringify(result), /example/);
  const registry = buildRegistry(result);
  assert.deepEqual(registry.userNames, ['normal']);
  for (const actor of ['user', 'agent'] as const) {
    assert.equal(registry.resolve('block', actor).decision, 'deny');
    assert.equal(registry.resolve('inline', actor).decision, 'deny');
    assert.equal(registry.resolve('normal', actor).decision, 'ask');
  }
});

test('custom config, no Git ancestor, malformed metadata and symlink escape', async t => {
  const { cwd, home, config, local, skill, options } = await fixture(t);
  const configDir = join(home, 'custom');
  await skill(config, 'outside');
  await skill(configDir, 'custom');
  await skill(local, 'bad', '---\nuser-invocable: [bad\n---\nbody');
  await skill(local, 'good', '---\r\nuser-invocable: false\r\n---\r\nbody');
  await symlink(join(config, 'skills/outside'), join(cwd, '.claude/skills/link'), 'junction');
  const result = await discover({ ...options, configDir });
  assert.deepEqual(result.candidates.map(s => s.name), ['custom', 'good']);
  assert.equal(result.candidates[1].metadata['user-invocable'], false);
  assert.match(result.diagnostics[0], /Malformed/);
});

test('synced manifests exclude stale folders, incomplete rounds and ambiguous accounts', async t => {
  const { account, file, options } = await fixture(t);
  const a = await account('a');
  assert.equal((await discover(options)).candidates.length, 0);
  await file(join(a, '.last-complete-round'), 'complete');
  const single = await discover(options);
  assert.deepEqual(single.candidates.map(s => s.name), ['pdf']);
  assert.deepEqual(single.candidates[0].origin, { kind: 'synced', source: 'anthropic' });
  await account('b');
  const ambiguous = await discover(options);
  assert.equal(ambiguous.candidates.length, 0);
  assert.match(ambiguous.diagnostics[0], /active synced account/);
  assert.equal((await discover({ ...options, activeAccount: 'a' })).candidates.length, 1);
  await file(join(a, 'manifest.json'), { skills: [{ name: '../outside', source: 'anthropic' }] });
  assert.equal((await discover({ ...options, activeAccount: 'a' })).candidates.length, 0);
});

test('synced plugin generation and trusted local enablement are resolved together', async t => {
  const { file, config, local, options, skill } = await fixture(t);
  const dir = join(config, 'plugins/synced/account');
  await file(join(config, 'settings.json'), { enabledPlugins: { 'tools@synced': false } });
  await file(join(local, 'settings.local.json'), { enabledPlugins: { 'tools@synced': true } });
  await file(join(dir, '.last-complete-round'), 'complete');
  await file(join(dir, 'manifest.json'), { plugins: [{ pluginId: 'fixture', name: 'tools', generation: 2 }] });
  await skill(join(dir, 'tools~g1'), 'stale');
  await skill(join(dir, 'tools~g2'), 'current');
  const result = await discover(options);
  assert.deepEqual(result.candidates.map(s => s.name), ['current']);
  assert.deepEqual(result.candidates[0].origin, {
    kind: 'plugin', scope: 'synced', pluginName: 'tools', id: 'tools@synced',
  });
  assert.equal((await discover({ ...options, trusted: false })).candidates.length, 0);
});

test('sync opt-out skips cached skills; shared project cannot re-enable', async t => {
  const { account, file, config, local, options } = await fixture(t);
  await file(join(await account('one'), '.last-complete-round'), 'done');
  await file(join(config, 'settings.json'), { syncClaudeAiSkills: false });
  await file(join(local, 'settings.json'), { syncClaudeAiSkills: true });
  assert.equal((await discover(options)).candidates.length, 0);
});
