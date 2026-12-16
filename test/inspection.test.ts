import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Candidate } from '../src/discovery.ts';
import { details, filterEntries, sources, status, visibilities } from '../src/inspection.ts';
import { buildRegistry } from '../src/registry.ts';

function skill(name: string, metadata: Candidate['metadata'] = {}, origin: Candidate['origin'] = { kind: 'personal' }): Candidate {
  return { name, metadata, origin, file: `/skills/${name}/SKILL.md`, shellExpansion: false };
}

const pdf = skill('pdf', { description: 'Read Documents' }, { kind: 'synced', source: 'anthropic' });

test('search combines source and effective visibility with names, aliases and descriptions', () => {
  const { entries } = buildRegistry({
    candidates: [pdf, skill('read', { description: 'Documents' }), skill('review', {}, { kind: 'project', relativeDir: 'apps/web' })],
    layers: [], diagnostics: [],
  }, ['read']);
  assert.equal(sources[0], 'all');
  assert.equal(visibilities[0], 'all');
  assert.deepEqual(filterEntries(entries, ' ', 'all', 'all'), entries);
  assert.deepEqual(filterEntries(entries, ' DOCuments ', 'synced', 'on'), [entries[0]]);
  assert.deepEqual(filterEntries(entries, 'documents', 'all', 'off'), []);
  assert.deepEqual(filterEntries(entries, 'ANTHROPIC-SKILLS:', 'all', 'all'), [entries[0]]);
  assert.deepEqual(filterEntries(entries, 'claude:read', 'personal', 'on'), [entries[1]]);
  assert.deepEqual(filterEntries(entries, 'web:review', 'project', 'all'), [entries[2]]);
  assert.ok(details(entries[2]).includes('Source: project (apps/web)'));
  assert.deepEqual(filterEntries([], '', 'all', 'all'), []);
});

test('status filters reflect policy decisions rather than configured overrides', () => {
  const { entries } = buildRegistry({
    candidates: [
      skill('both'), skill('limited'), skill('manual', { 'disable-model-invocation': true }),
      skill('auto', { 'user-invocable': false }), skill('disabled'), skill('neither', { 'user-invocable': false }),
      skill('unsupported', { context: 'fork' }), skill('restricted'), skill('both', {}, { kind: 'project', relativeDir: '' }),
    ],
    layers: [{ scope: 'user', path: '/settings.json', values: {
      skillOverrides: { limited: 'name-only', auto: 'name-only', disabled: 'off', neither: 'user-invocable-only' },
      permissions: { deny: ['Skill(restricted)'] },
    } }], diagnostics: [],
  });
  const expected = ['on', 'name-only', 'user-only', 'agent-only', 'off', 'off', 'blocked', 'blocked', 'shadowed'];
  assert.deepEqual(entries.map(status), expected);
  for (const label of new Set(expected)) {
    assert.ok(visibilities.some(value => value === label));
    assert.deepEqual(filterEntries(entries, '', 'all', label), entries.filter((_, i) => expected[i] === label));
  }
  assert.match(details(entries[2]).join('\n'), /disable-model-invocation: true/);
  assert.match(details(entries[3]).join('\n'), /User: deny\nAgent: allow \(listing: name-only\)/);
  assert.match(details(entries[6]).join('\n'), /Blocked: .*context/);
  assert.ok(details(entries[7]).includes('Permission: deny Skill(restricted) from /settings.json'));
  assert.ok(details(entries[8]).includes('Command: unavailable'));
  assert.match(details(entries[8]).join('\n'), /Shadowed by personal/);
});

test('synced details prefer short commands and retain user-visible evidence for name-only entries', () => {
  const { entries: [entry] } = buildRegistry({ candidates: [pdf], diagnostics: [], layers: [
    { scope: 'user', path: '/user/settings.json', values: { skillOverrides: { 'anthropic-skills:pdf': 'off' } } },
    { scope: 'local', path: '/repo/settings.local.json', values: {
      skillOverrides: { 'anthropic-skills:pdf': 'name-only' }, permissions: { ask: ['Skill(pdf)'] },
    } },
  ] });
  assert.equal(status(entry), 'name-only · ask');
  assert.deepEqual(filterEntries([entry], '', 'synced', 'name-only'), [entry]);
  const lines = details(entry);
  for (const line of [
    'Description: Read Documents', 'Source: synced (anthropic)', 'Path: /skills/pdf/SKILL.md',
    'Command: /skill:pdf', 'Aliases: /skill:anthropic-skills:pdf', 'User: ask', 'Agent: ask (listing: name-only)',
    'Override: name-only', 'skillOverrides: off from /user/settings.json',
    'skillOverrides: name-only from /repo/settings.local.json', 'Permission: ask Skill(pdf) from /repo/settings.local.json',
  ]) assert.ok(lines.includes(line), line);
});

test('plugin evidence distinguishes usable native fallback, warnings and occupied routes', () => {
  const plugin = skill('review', { model: 'other', 'allowed-tools': 'Read' },
    { kind: 'plugin', id: 'tools@local', pluginName: 'tools', scope: 'project' });
  const discovery = { candidates: [plugin], layers: [], diagnostics: [] };
  const [entry] = buildRegistry(discovery, ['tools:review']).entries;
  assert.equal(status(entry), 'on · fallback · warning');
  const lines = details(entry);
  assert.ok(lines.includes('Source: plugin tools (tools@local, project)'));
  assert.ok(lines.includes('Command: /skill:claude:tools:review'));
  assert.match(lines.join('\n'), /Native Pi owns \/skill:tools:review/);
  assert.match(lines.join('\n'), /skillOverrides do not apply/);
  assert.equal(lines.filter(line => line.startsWith('Warning:')).length, 2);
  const [busy] = buildRegistry(discovery, ['tools:review', 'claude:tools:review']).entries;
  assert.ok(details(busy).includes('Conflict: Occupied fallback: claude:tools:review'));
  assert.ok(details(busy).includes('Command: unavailable'));
});
