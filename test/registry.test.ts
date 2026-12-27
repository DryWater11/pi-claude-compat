import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Candidate } from '../src/discovery.ts';
import { buildRegistry } from '../src/registry.ts';
import type { Layer } from '../src/sources.ts';

function skill(name: string, metadata: Candidate['metadata'] = {}, origin: Candidate['origin'] = { kind: 'personal' }): Candidate {
  return { name, metadata: { description: 'private description', ...metadata }, origin, file: `/private/${name}/SKILL.md`, shellExpansion: false };
}
function layer(values: Layer['values'], scope: Layer['scope'] = 'user'): Layer {
  return { values, scope, path: `/${scope}/settings.json` };
}
function registry(candidates: Candidate[], layers: Layer[] = [], native: string[] = []) {
  return buildRegistry({ candidates, layers, diagnostics: [] }, native);
}
const synced = skill('pdf', {}, { kind: 'synced', source: 'anthropic' });
const plugin = skill('review', {}, { kind: 'plugin', pluginName: 'tools', id: 'tools@local', scope: 'user' });
const nested = skill('review', {}, { kind: 'project', relativeDir: 'apps/web' });

for (const [override, metadata, user, agent, description] of [
  ['on', {}, true, true, true],
  ['name-only', {}, true, true, false],
  ['user-invocable-only', {}, true, false, false],
  ['off', {}, false, false, false],
  ['on', { 'user-invocable': false }, false, true, true],
  ['on', { 'disable-model-invocation': true }, true, false, false],
  ['name-only', { 'user-invocable': false }, false, true, false],
  ['user-invocable-only', { 'user-invocable': false }, false, false, false],
] as const) {
  test(`visibility: ${override} ${JSON.stringify(metadata)}`, () => {
    const reg = registry([skill('test', metadata)], [layer({ skillOverrides: { test: override } })]);
    assert.deepEqual(reg.userNames, user ? ['test'] : []);
    assert.equal(reg.resolve('test', 'user').decision, user ? 'allow' : 'deny');
    assert.equal(reg.resolve('test', 'agent').decision, agent ? 'allow' : 'deny');
    assert.deepEqual(reg.agentListing, !agent ? [] : [description ? { name: 'test', description: 'private description' } : { name: 'test' }]);
  });
}

test('per-key precedence retains provenance and ignores plugin overrides', () => {
  const reg = registry([skill('one'), skill('two'), plugin], [
    layer({ skillOverrides: { one: 'off', two: 'off', 'tools:review': 'off' } }),
    layer({ skillOverrides: { one: 'name-only' } }, 'project'),
    layer({ skillOverrides: { one: 'user-invocable-only' } }, 'local'),
  ]);
  assert.deepEqual(reg.entries[0].policy.overrides.map(o => o.value), ['off', 'name-only', 'user-invocable-only']);
  assert.deepEqual(reg.userNames, ['one', 'tools:review']);
  assert.deepEqual(reg.agentListing.map(s => s.name), ['tools:review']);
});

test('canonical overrides control both synced routes; agent receives one qualified name only', () => {
  for (const override of ['off', 'name-only']) {
    const reg = registry([synced], [layer({ skillOverrides: { 'anthropic-skills:pdf': override } })]);
    for (const actor of ['user', 'agent'] as const) {
      for (const name of ['pdf', 'anthropic-skills:pdf']) {
        assert.equal(reg.resolve(name, actor).decision, override === 'off' ? 'deny' : 'allow');
      }
    }
    assert.deepEqual(reg.agentListing, override === 'off' ? [] : [{ name: 'anthropic-skills:pdf' }]);
  }
  assert.deepEqual(registry([synced], [], ['pdf']).userNames, ['anthropic-skills:pdf']);
  assert.equal(registry([synced, skill('pdf')]).resolve('pdf', 'user').entry?.candidate.origin.kind, 'personal');
});

test('every synced source uses the anthropic-skills name that Claude settings use', () => {
  for (const source of ['anthropic', 'anthropic-example', 'custom']) {
    const docs = skill('docs', {}, { kind: 'synced', source });
    const off = registry([docs], [layer({ skillOverrides: { 'anthropic-skills:docs': 'off' } })]);
    assert.deepEqual(off.userNames, [], source);
    assert.deepEqual(off.agentListing, [], source);
    assert.deepEqual(registry([docs]).userNames.sort(), ['anthropic-skills:docs', 'docs'], source);
  }
});

test('native precedence, namespace collisions, personal over project and qualified nested names', () => {
  const project = skill('review', {}, { kind: 'project', relativeDir: '' });
  const candidates = [project, nested, skill('code', { name: 'review' }), plugin];
  const reg = registry(candidates, [], ['review']);
  assert.equal(reg.resolve('review', 'user').decision, 'unowned');
  assert.equal(reg.resolve('claude:review', 'user').entry?.candidate.origin.kind, 'personal');
  assert.match(reg.entries[0].conflict!, /Shadowed/);
  assert.equal(reg.resolve('apps/web:review', 'agent').decision, 'allow');
  assert.equal(reg.resolve('tools:review', 'user').decision, 'allow');
  const busy = registry(candidates, [], ['review', 'claude:review']);
  assert.equal(busy.resolve('claude:review', 'user').decision, 'unowned');
  assert.match(busy.entries[2].conflict!, /Occupied/);
  const ambiguous = registry([skill('a', { name: 'review' }), skill('review')]);
  assert.equal(ambiguous.resolve('review', 'user').decision, 'deny');
  assert.deepEqual(ambiguous.agentListing, []);
});

test('deny beats ask beats allow across layers and Pi aliases', () => {
  const layers = [
    layer({ permissions: { deny: ['Skill(review)'] } }),
    layer({ permissions: { ask: ['Skill(claude:review *)'] } }, 'project'),
    layer({ permissions: { allow: ['Skill'] } }, 'local'),
  ];
  for (const [index, decision] of ['deny', 'ask', 'allow'].entries()) {
    const reg = registry([skill('review')], layers.slice(index), ['review']);
    for (const actor of ['user', 'agent'] as const) assert.equal(reg.resolve('claude:review', actor).decision, decision);
    assert.equal(reg.entries[0].policy.permission('claude:review')?.path, layers[index].path);
    assert.equal(reg.resolve('review', 'user').decision, 'unowned');
  }
});

test('permission matching covers aliases, nested names, namespace boundaries and synced plugin form', () => {
  for (const rule of ['Skill(pdf)', 'Skill(anthropic-skills:pdf)', 'Skill(anthropic-skills *)', 'Skill(pdf:pdf)', 'Skill(skill:pdf)', 'Skill', 'Skill(*)']) {
    const reg = registry([synced], [layer({ permissions: { deny: [rule] } })]);
    assert.deepEqual(reg.userNames, [], rule);
    assert.equal(reg.resolve('anthropic-skills:pdf', 'agent').decision, 'deny', rule);
    assert.equal(reg.resolve('pdf', 'user').decision, 'deny', rule);
  }
  const reg = registry([synced, nested, plugin], [layer({ permissions: { deny: ['Skill(anthropic *)', 'Skill(review)'] } })]);
  assert.equal(reg.resolve('apps/web:review', 'agent').decision, 'deny');
  assert.equal(reg.resolve('tools:review', 'agent').decision, 'allow');
  assert.equal(reg.resolve('pdf', 'agent').decision, 'allow');
});

test('reserved synced and literal skill namespaces cannot bypass restrictions', () => {
  const impostor = skill('pdf', {}, { kind: 'plugin', pluginName: 'anthropic-skills', id: 'anthropic-skills@local', scope: 'user' });
  const literal = skill('pdf', {}, { kind: 'plugin', pluginName: 'skill', id: 'skill@local', scope: 'user' });
  const reg = registry([impostor, synced, literal], [layer({
    skillOverrides: { 'anthropic-skills:pdf': 'off' }, permissions: { ask: ['Skill(skill:pdf)'] },
  })]);
  assert.match(reg.entries[0].conflict!, /Reserved/);
  for (const actor of ['agent', 'user'] as const) {
    assert.equal(reg.resolve('anthropic-skills:pdf', actor).decision, 'deny');
    assert.equal(reg.resolve('skill:pdf', actor).decision, 'ask');
  }
});

test('incompatible or malformed restrictions never silently allow invocation', () => {
  for (const metadata of [{ context: 'fork' }, { agent: 'Explore' }, { 'disallowed-tools': 'Bash' }, { permissionMode: 'unknown' }, { 'user-invocable': 'no' }]) {
    const reg = registry([skill('test', metadata)]);
    assert.ok(reg.entries[0].policy.blocks.length);
    assert.deepEqual(reg.userNames, []);
    assert.deepEqual(reg.agentListing, []);
  }
  for (const values of [{ skillOverrides: { test: 'invalid' } }, { permissions: { deny: ['Skill(test*bad)'] } }]) {
    assert.equal(registry([skill('test')], [layer(values)]).resolve('test', 'agent').decision, 'deny');
  }
  const reg = registry([skill('test', { model: 'other', 'allowed-tools': ['Read'], description: '<test>\n' })]);
  assert.equal(reg.entries[0].policy.warnings.length, 2);
  assert.deepEqual(reg.agentListing, [{ name: 'test', description: '&lt;test&gt; ' }]);
});
