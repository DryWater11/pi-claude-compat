import { stripVTControlCharacters } from 'node:util';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { parseKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { readOriginal } from './execution.ts';
import { details, filterEntries, sources, status, visibilities, type Entry } from './inspection.ts';
import type { buildRegistry } from './registry.ts';

type Registry = ReturnType<typeof buildRegistry>;
type Action = 'back' | 'open' | 'search' | 'source' | 'visibility' | 'diagnostics' | 'preview' | 'run';

// File text, including terminal escapes and bidi controls, is data, not TUI markup.
function plain(value: string) {
  return value.replaceAll('\t', '    ').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�');
}

// Pad plain cells into columns, without the colour resets truncation adds.
// Only the first column shrinks, so the others stay visible in narrow terminals.
function align(rows: string[][], width: number) {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map(row => visibleWidth(row[i]))));
  const others = widths.slice(1).reduce((sum, w) => sum + w + 2, 0);
  widths[0] = Math.min(widths[0], Math.max(8, width - others));
  return rows.map(row => row.map((cell, i) => stripVTControlCharacters(truncateToWidth(cell, widths[i], '…', true))));
}

export async function inspectSkills(ctx: ExtensionContext, registry: Registry, nativePaths: Set<string>, active: () => boolean) {
  let query = '', source = 0, visibility = 0, selected = 0;
  const diagnostics = [...registry.diagnostics];
  for (const entry of registry.entries) {
    if (nativePaths.has(entry.candidate.file)) diagnostics.push(`Also loaded independently by Pi: ${entry.candidate.file}`);
  }
  function check() {
    if (!active()) throw new Error('Registry changed');
  }

  // Each dialog owns one viewport. Keep only the list selection across dialogs.
  function screen(title: string, rows: string[] | string[][], help: string, keys: Record<string, Action>, list = false) {
    check();
    const cells = rows.map(row => [row].flat().map(plain));
    const text = cells.map(row => row.join('  '));
    return ctx.ui.custom<Action>((tui, theme, kb, done) => {
      let offset = 0, page = 1, width = 0, lines = text;
      function limit() { return Math.max(0, lines.length - (list ? 1 : page)); }
      return {
        invalidate() { width = 0; },
        render(columns) {
          if (!active()) return [truncateToWidth('Session changed. Esc to exit.', columns)];
          const w = Math.max(1, columns);
          if (width !== w) {
            lines = list
              ? align(cells, w - 2).map(row => row.join('  '))
              : text.flatMap(line => line ? wrapTextWithAnsi(line, Math.max(2, w)) : ['']);
            width = w;
          }
          const hints = wrapTextWithAnsi(help, Math.max(2, w));
          page = Math.max(1, Math.min(18, tui.terminal.rows - hints.length - 5));
          if (list) {
            selected = Math.min(selected, limit());
            offset = Math.max(0, Math.min(selected - Math.floor(page / 2), lines.length - page));
          } else offset = Math.min(offset, limit());
          const position = lines.length ? `${(list ? selected : offset) + 1}/${lines.length}` : '0/0';
          const body = lines.slice(offset, offset + page).map((line, i) => !list ? line :
            offset + i === selected ? theme.fg('accent', `› ${line}`) : `  ${line}`);
          return [theme.fg('accent', `${position}  ${plain(title)}`),
            ...(body.length ? body : ['No matching skills']), ...hints.map(h => theme.fg('muted', h))]
            .map(line => truncateToWidth(line, w));
        },
        handleInput(data) {
          if (!active() || kb.matches(data, 'tui.select.cancel')) return done('back');
          if (list && lines.length && kb.matches(data, 'tui.select.confirm')) return done('open');
          const key = parseKey(data);
          if (key && Object.hasOwn(keys, key)) return done(keys[key]);
          const delta = kb.matches(data, 'tui.select.up') ? -1 : kb.matches(data, 'tui.select.down') ? 1 :
            kb.matches(data, 'tui.select.pageUp') ? -page : kb.matches(data, 'tui.select.pageDown') ? page : 0;
          const next = Math.min(limit(), Math.max(0, (list ? selected : offset) + delta));
          if (list) selected = next;
          else offset = next;
          tui.requestRender();
        },
      };
    }, { blocked: { kind: 'question', message: 'Inspect Claude skills' } });
  }

  const scroll = '↑↓ PgUp/PgDn scroll · Esc back';
  while (true) {
    const entries = filterEntries(registry.entries, query, sources[source], visibilities[visibility]);
    const action = await screen(`Claude skills${query ? ` / ${query}` : ''}`,
      entries.map(e => [e.canonical, status(e), e.candidate.origin.kind]),
      `/ search · s source: ${sources[source]} · v visibility: ${visibilities[visibility]} · d diagnostics (${diagnostics.length}) · ↑↓ move · Enter details · Esc close`,
      { '/': 'search', s: 'source', v: 'visibility', d: 'diagnostics' }, true);
    check();
    if (!action || action === 'back') return;
    if (action === 'diagnostics') {
      await screen('Diagnostics', diagnostics.length ? diagnostics : ['No diagnostics'], scroll, {});
      continue;
    }
    if (action !== 'open') {
      if (action === 'search') {
        const value = await ctx.ui.input('Search name or description (empty clears)', query);
        if (value === undefined) continue;
        query = value.trim();
      }
      if (action === 'source') source = (source + 1) % sources.length;
      if (action === 'visibility') visibility = (visibility + 1) % visibilities.length;
      selected = 0;
      continue;
    }
    const entry = entries[selected];
    const name = entry.names.find(alias => {
      const route = registry.resolve(alias, 'user');
      return route.entry === entry && route.decision !== 'deny';
    });
    const info = details(entry);
    if (nativePaths.has(entry.candidate.file)) info.push('Warning: Pi also loads this file independently of Claude policy.');
    while (true) {
      const choice = await screen(entry.canonical, info, `p preview · ${name ? 'r invoke · ' : ''}${scroll}`,
        name ? { p: 'preview', r: 'run' } : { p: 'preview' });
      check();
      if (!choice) return;
      if (choice === 'back') break;
      if (choice === 'preview') {
        let raw: string;
        try { raw = await readOriginal(entry.candidate); }
        catch { raw = 'Original file unavailable or unsafe. Try /reload.'; }
        await screen('SKILL.md · read-only', raw.split(/\r?\n/), scroll, {});
      }
      if (choice === 'run' && name) {
        const args = await ctx.ui.input(`/skill:${name} — arguments`, 'Enter to invoke, Esc to cancel');
        check();
        if (args !== undefined) return { name, args };
      }
    }
  }
}
