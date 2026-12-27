import { fuzzyFilter, type AutocompleteProvider } from '@earendil-works/pi-tui';

const PREFIX = 'skill:';
const bare = (value: string) => value.startsWith(PREFIX) ? value.slice(PREFIX.length) : value;

/** Merge only slash-command suggestions. File and argument completion stay with Pi. */
export function withSkills(current: AutocompleteProvider, names: () => string[]): AutocompleteProvider {
  return {
    triggerCharacters: current.triggerCharacters,
    applyCompletion(lines, row, col, item, prefix) {
      // Pi treats an additional slash in a nested namespace as a file path.
      if (row === 0 && prefix.startsWith('/') && prefix.slice(1).includes('/') &&
          names().includes(bare(item.value))) {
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
      // Offer the short form unless the prefix was typed or Pi has its own command with that name.
      const extra = fuzzyFilter(names().filter(name => !existing.has(PREFIX + name)), bare(query), name => name)
        .map(name => query.startsWith(PREFIX) || existing.has(name) ? PREFIX + name : name)
        .map(value => ({ label: value, value }));
      if (!extra.length) return original;
      // Enter runs the first item, so a name typed in full must not lose to a fuzzy match.
      const rank = ({ value }: { value: string }) =>
        value === query ? 0 : bare(value) === bare(query) ? 1 : bare(value).startsWith(bare(query)) ? 2 : 3;
      const items = [...(original?.items ?? []), ...extra].sort((a, b) => rank(a) - rank(b));
      return { prefix, items };
    },
  };
}
