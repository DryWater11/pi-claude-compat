import { fuzzyFilter, type AutocompleteProvider } from '@earendil-works/pi-tui';

/** Merge only slash-command suggestions. File and argument completion stay with Pi. */
export function withSkills(current: AutocompleteProvider, names: () => string[]): AutocompleteProvider {
  return {
    triggerCharacters: current.triggerCharacters,
    applyCompletion(lines, row, col, item, prefix) {
      // Pi treats an additional slash in a nested namespace as a file path.
      if (row === 0 && prefix.startsWith('/') && prefix.slice(1).includes('/') &&
          item.value.startsWith('skill:') && names().includes(item.value.slice(6))) {
        const result = [...lines];
        const command = `/${item.value} `;
        result[row] = command + lines[row].slice(col);
        return { lines: result, cursorLine: row, cursorCol: command.length };
      }
      return current.applyCompletion(lines, row, col, item, prefix);
    },
    shouldTriggerFileCompletion: current.shouldTriggerFileCompletion?.bind(current),
    async getSuggestions(lines, row, col, options) {
      const original = await current.getSuggestions(lines, row, col, options);
      const prefix = lines[row].slice(0, col);
      if (row !== 0 || options.force || !/^\/[^\s]*$/.test(prefix) || options.signal.aborted ||
          (original && original.prefix !== prefix)) return original;
      const query = prefix.slice(1);
      const existing = new Set(original?.items.map(item => item.value));
      const matches = fuzzyFilter(names(), query, name => `skill:${name}`);
      const extra = matches.map(name => `skill:${name}`).filter(value => !existing.has(value))
        .map(value => ({ label: value, value }));
      if (!extra.length) return original;
      return { prefix, items: [...(original?.items ?? []), ...extra] };
    },
  };
}
