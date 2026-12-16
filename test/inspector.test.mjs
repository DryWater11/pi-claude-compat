import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getKeybindings } from '@earendil-works/pi-tui';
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
