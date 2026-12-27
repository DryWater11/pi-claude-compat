import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { discoverPlugins } from '../src/plugins.ts';

async function file(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
}

async function fixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), 'cf-plugins-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const configDir = join(temp, 'custom');
  const projectRoot = join(temp, 'repo');
  const plugins = join(configDir, 'plugins');
  const cache = join(plugins, 'cache');
  const syncedDir = join(plugins, 'synced', 'selected');
  const index = join(plugins, 'installed_plugins.json');
  const enabledPlugins: Record<string, boolean> = {};
  const installations: Record<string, unknown[]> = {};
  async function plugin(name: string, root = join(cache, 'market', name, '1'), extra = {}) {
    await file(join(root, '.claude-plugin', 'plugin.json'), { name, ...extra });
    await file(join(root, 'skills', 'demo', 'SKILL.md'), 'instructions');
    return root;
  }
  async function install(name: string, extra = {}) {
    const installPath = await plugin(name, undefined, extra);
    enabledPlugins[`${name}@market`] = true;
    installations[`${name}@market`] = [{ scope: 'user', installPath }];
    return installPath;
  }
  const save = () => file(index, { version: 2, plugins: installations });
  const discover = (options = {}) => discoverPlugins({ configDir, enabledPlugins, ...options });
  return { index, cache, syncedDir, projectRoot, enabledPlugins, installations, plugin, install, save, discover };
}

test('only explicitly enabled v2 installations contribute original skills directories', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.discover(), { roots: [], diagnostics: [] });
  const root = await f.install('good', { skills: ['./skills/'] });
  await file(join(root, 'skills', 'demo', 'hooks', 'support.js'), 'support');
  await f.plugin('good', join(f.cache, 'market', 'good', 'stale'));
  await f.install('disabled');
  f.enabledPlugins['disabled@market'] = false;
  await f.install('unset');
  delete f.enabledPlugins['unset@market'];
  f.enabledPlugins.unset = true;
  await f.save();
  const result = await f.discover();
  assert.deepEqual(result.roots, [{ name: 'good', id: 'good@market', scope: 'user', path: join(root, 'skills') }]);
  assert.match(result.diagnostics.join('\n'), /disabled@market.*disabled/);
  assert.match(result.diagnostics.join('\n'), /unset@market/);
});

test('project and local records require an exact trusted root; multiple active records fail closed', async t => {
  const f = await fixture(t);
  for (const scope of ['project', 'local']) {
    const installPath = await f.install(scope);
    f.installations[`${scope}@market`] = [
      { scope, installPath, projectPath: f.projectRoot },
      { scope, installPath, projectPath: `${f.projectRoot}-other` },
    ];
  }
  await f.save();
  assert.deepEqual((await f.discover()).roots, []);
  const trusted = { projectRoot: f.projectRoot };
  assert.deepEqual((await f.discover(trusted)).roots.map(r => r.scope), ['project', 'local']);
  f.installations['project@market']!.push({ scope: 'user', installPath: join(f.cache, 'stale') });
  await f.save();
  const result = await f.discover(trusted);
  assert.deepEqual(result.roots.map(r => r.name), ['local']);
  assert.match(result.diagnostics.join('\n'), /project@market.*ambiguous/);
});

test('mixed declarations and auto-discovered components are rejected independently', async t => {
  const f = await fixture(t);
  for (const key of ['hooks', 'mcpServers', 'commands', 'agents', 'lspServers', 'outputStyles']) {
    await f.install(key, { [key]: './custom' });
  }
  for (const [i, path] of ['hooks/hooks.json', '.mcp.json', 'commands/x.md', 'agents/x.md', '.lsp.json'].entries()) {
    await file(join(await f.install(`auto-${i}`), path), {});
  }
  await f.save();
  const result = await f.discover();
  assert.deepEqual(result.roots, []);
  assert.equal(result.diagnostics.filter(d => d.includes('mixed')).length, 11);
});

test('unsafe paths, symlinks and malformed records do not hide unrelated valid plugins', async t => {
  const f = await fixture(t);
  const good = await f.install('good');
  await f.install('escape', { skills: '../good/skills' });
  const outside = await f.plugin('outside', f.projectRoot);
  f.installations['outside@market'] = [{ scope: 'user', installPath: outside }];
  f.enabledPlugins['outside@market'] = true;
  const linked = await f.install('linked');
  await rm(join(linked, 'skills'), { recursive: true });
  await symlink(join(good, 'skills'), join(linked, 'skills'), 'junction');
  await file(join(await f.install('broken'), '.claude-plugin', 'plugin.json'), '{');
  f.installations.bad = [null];
  await f.save();
  const result = await f.discover();
  assert.deepEqual(result.roots.map(r => r.name), ['good']);
  for (const name of ['escape', 'outside', 'linked', 'broken', 'bad']) {
    assert.ok(result.diagnostics.some(d => d.startsWith(name)));
  }
  for (const index of ['{', { version: 1, plugins: f.installations }, { version: 2, plugins: [] }]) {
    await file(f.index, index);
    const invalid = await f.discover();
    assert.deepEqual(invalid.roots, []);
    assert.match(invalid.diagnostics.join('\n'), /installed_plugins.json/);
  }
});

test('synced plugins come only from the selected manifest, never other accounts or unlisted caches', async t => {
  const f = await fixture(t);
  const { syncedDir } = f;
  const root = await f.plugin('cloud', join(syncedDir, 'current'));
  await f.plugin('stale', join(syncedDir, 'stale'));
  await f.plugin('other', join(dirname(syncedDir), 'second', 'other'));
  const mixed = await f.plugin('mixed', join(syncedDir, 'mixed'));
  await file(join(mixed, '.mcp.json'), {});
  for (const name of ['cloud', 'stale', 'other', 'mixed']) f.enabledPlugins[`${name}@synced`] = true;
  assert.deepEqual((await f.discover({ syncedDir })).roots, []);
  await file(join(syncedDir, 'manifest.json'), { plugins: {
    cloud: { path: 'current' }, other: { path: '../second/other' }, mixed: { path: 'mixed' },
  } });
  assert.deepEqual((await f.discover()).roots, []);
  const result = await f.discover({ syncedDir });
  assert.deepEqual(result.roots, [{ name: 'cloud', id: 'cloud@synced', scope: 'synced', path: join(root, 'skills') }]);
  assert.match(result.diagnostics.join('\n'), /other.*unsafe/);
  assert.match(result.diagnostics.join('\n'), /mixed.*\.mcp.json/);

  await file(join(syncedDir, 'manifest.json'), { plugins: [
    { name: 'cloud', path: 'current' }, { name: 'stale', hooks: './custom.json' },
    { name: 'mixed', enabled: false }, null,
  ] });
  const updated = await f.discover({ syncedDir });
  assert.deepEqual(updated.roots, result.roots);
  assert.match(updated.diagnostics.join('\n'), /stale.*hooks/);
  assert.equal(updated.diagnostics.length, 3);
});
