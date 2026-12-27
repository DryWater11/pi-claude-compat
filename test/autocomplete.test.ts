import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CombinedAutocompleteProvider, type AutocompleteProvider } from '@earendil-works/pi-tui';
import { withSkills } from '../src/autocomplete.ts';

const options = { signal: new AbortController().signal };

test('completes qualified nested names without losing the leading slash', async () => {
  const native = new CombinedAutocompleteProvider([], process.cwd());
  const provider = withSkills(native, () => ['apps/web:review']);
  for (const [prefix, command] of [['/skill:apps/w', '/skill:apps/web:review '], ['/apps/w', '/apps/web:review ']]) {
    const matches = await provider.getSuggestions([prefix], 0, prefix.length, options);
    assert.ok(matches);
    const applied = provider.applyCompletion([prefix], 0, prefix.length, matches.items[0], matches.prefix);
    assert.deepEqual(applied.lines, [command]);
    assert.equal(applied.cursorCol, applied.lines[0].length);
  }
});

test('offers names without the prefix, exact matches first, and keeps the prefix where Pi owns the name', async () => {
  const native = new CombinedAutocompleteProvider([{ name: 'model' }, { name: 'my-impl' }, { name: 'skill:review' }], process.cwd());
  const provider = withSkills(native, () => ['impl', 'model', 'claude:review']);
  const values = async (prefix: string) =>
    (await provider.getSuggestions([prefix], 0, prefix.length, options))?.items.map(item => item.value);
  assert.deepEqual(await values('/impl'), ['impl', 'my-impl']);
  assert.deepEqual(await values('/model'), ['model', 'skill:model']);
  assert.deepEqual(await values('/skill:impl'), ['skill:impl']);
  assert.deepEqual(await values('/claude:rev'), ['claude:review']);
});

test('preserves native results, argument and forced file completions, and trigger behavior', async () => {
  const native: AutocompleteProvider = {
    triggerCharacters: ['@'],
    shouldTriggerFileCompletion: () => true,
    async getSuggestions([prefix]) {
      return { prefix, items: [{ value: 'skill:existing', label: 'native' }] };
    },
    applyCompletion: () => ({ lines: ['existing'], cursorLine: 0, cursorCol: 8 }),
  };
  const provider = withSkills(native, () => ['existing', 'example']);
  assert.deepEqual(provider.triggerCharacters, ['@']);
  assert.equal(provider.shouldTriggerFileCompletion?.([''], 0, 0), true);
  const merged = await provider.getSuggestions(['/ex'], 0, 3, options);
  assert.deepEqual(merged?.items.map(item => item.label), ['native', 'example']);
  for (const [prefix, force] of [['/skill:example arg', false], ['/ex', true], ['@file', false]] as const) {
    const result = await provider.getSuggestions([prefix], 0, prefix.length, { ...options, force });
    assert.deepEqual(result?.items.map(item => item.label), ['native']);
  }
});
