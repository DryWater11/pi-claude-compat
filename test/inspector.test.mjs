import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { getKeybindings, visibleWidth } from '@earendil-works/pi-tui';
import { inspectSkills } from '../src/inspector.ts';
import { buildRegistry } from '../src/registry.ts';

test('a stale session cannot continue showing project details or request a preview', async () => {
  const file = '/repo/.claude/skills/demo/SKILL.md';
  const registry = buildRegistry({ layers: [], diagnostics: [], candidates: [{
    name: 'demo', file, metadata: { description: 'project content' }, shellExpansion: false,
    origin: { kind: 'project', relativeDir: '' },
  }] });
  let active = true, screens = 0;
  const ui = {
    async custom(factory) {
      let action;
      const view = factory({ terminal: { rows: 30 } }, { fg: (_, text) => text }, getKeybindings(), key => { action = key; });
      const frame = view.render(90).join('\n');
      if (++screens === 1) view.handleInput('\r');
      else {
        assert.match(frame, /project content/);
        assert.match(frame, /Pi also loads this file/);
        active = false;
        assert.deepEqual(view.render(90), ['Session changed. Esc to exit.']);
        view.handleInput('p');
        assert.equal(action, 'back');
      }
      return action;
    },
  };
  await assert.rejects(inspectSkills({ ui }, registry, new Set([file]), () => active), /Registry changed/);
  assert.equal(screens, 2);
});

test('the list aligns status and source, and shortens long names rather than losing those columns', async () => {
  const long = 'a-very-long-skill-name-that-does-not-fit-in-a-narrow-terminal';
  const skill = (name, kind, metadata = {}) => ({
    name, file: `/skills/${name}/SKILL.md`, metadata, shellExpansion: false,
    origin: kind === 'project' ? { kind, relativeDir: '' } : { kind },
  });
  const registry = buildRegistry({ layers: [], diagnostics: [], candidates: [
    skill('pdf', 'personal'), skill('技能', 'project', { 'disable-model-invocation': true }), skill(long, 'personal'),
  ] });
  const frames = {};
  await inspectSkills({ ui: {
    async custom(factory) {
      const view = factory({ terminal: { rows: 30 } }, { fg: (_, text) => text }, getKeybindings(), () => {});
      for (const width of [120, 50, 10]) frames[width] = view.render(width);
      return 'back';
    },
  } }, registry, new Set(), () => true);

  const column = (line, text) => visibleWidth(line.slice(0, line.lastIndexOf(text)));
  for (const width of [120, 50]) {
    const [pdf, wide, shortened] = frames[width].slice(1, 4);
    const status = column(pdf, 'on '), source = column(pdf, 'personal');
    assert.ok(status > 0 && source > status, pdf);
    assert.deepEqual([column(wide, 'user-only'), column(wide, 'project')], [status, source]);
    assert.deepEqual([column(shortened, 'on '), column(shortened, 'personal')], [status, source]);
    assert.equal(shortened.includes(long), width === 120);
    assert.equal(shortened.includes('…'), width === 50);
    // A colour reset inside the row would end the selection highlight early.
    assert.equal(shortened, stripVTControlCharacters(shortened));
  }
  for (const [width, lines] of Object.entries(frames)) {
    for (const line of lines) assert.ok(visibleWidth(line) <= Number(width), line);
  }
});
