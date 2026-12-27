import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { directory, folders, record, text } from './files.ts';
import { discoverPlugins } from './plugins.ts';
import { sources, type DiscoveryOptions, type Layer } from './sources.ts';
import { syncedNames, syncSources } from './sync.ts';

type Origin =
  | { kind: 'personal' }
  | { kind: 'project'; relativeDir: string }
  | { kind: 'synced'; source: string }
  | { kind: 'plugin'; id: string; pluginName: string; scope: string };

export interface Candidate {
  name: string;
  file: string;
  origin: Origin;
  metadata: Record<string, unknown>;
  shellExpansion: boolean;
}

export interface Discovery {
  candidates: Candidate[];
  layers: Layer[];
  diagnostics: string[];
}

/** Claude Code expands inline commands only at the start of a line or after whitespace. */
export function hasShellExpansion(body: string) {
  return /(?:^|\s)!`|^\s*```!/m.test(body);
}

export function parseSkill(content: string) {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(content)) return { metadata: {}, body: content };
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(content);
  if (!match) throw new Error('Unclosed frontmatter');
  const data: unknown = parse(match[1], { maxAliasCount: 0 });
  if (data != null && !record(data)) throw new Error('Invalid frontmatter');
  return { metadata: data ?? {}, body: content.slice(match[0].length).trimStart() };
}

/** Discovery returns evidence, never permission to invoke a candidate. */
export async function discover(options: DiscoveryOptions): Promise<Discovery> {
  const candidates: Candidate[] = [];
  const diagnostics: string[] = [];
  async function attempt<T>(read: () => Promise<T>) {
    try { return await read(); }
    catch (error) { diagnostics.push(String(error)); }
  }
  const config = await attempt(() => sources(options));
  // A broken settings layer might contain an off/deny rule for any source.
  if (!config) return { candidates, layers: [], diagnostics };

  async function add(root: string, name: string, origin: Origin) {
    await attempt(async () => {
      const dir = await directory(root, name);
      const file = join(root, name, 'SKILL.md');
      const content = dir && await text(file);
      if (!content?.trim()) throw new Error(`Missing or empty skill: ${file}`);
      try {
        const { metadata, body } = parseSkill(content);
        candidates.push({ name, file, origin, metadata, shellExpansion: hasShellExpansion(body) });
      } catch {
        diagnostics.push(`Malformed skill frontmatter: ${file}`);
      }
    });
  }
  async function scan(root: string | undefined, origin: Origin) {
    if (!root) return;
    for (const name of await folders(root)) {
      if (origin.kind !== 'plugin' && /^(synced|anthropic-skills)$/i.test(name)) continue;
      await add(root, name, origin);
    }
  }
  await attempt(async () => scan(await directory(config.configDir, 'skills'), { kind: 'personal' }));
  for (const project of config.projects) {
    if (join(project, '.claude') === config.configDir) continue;
    await attempt(async () => scan(await directory(project, '.claude', 'skills'), {
      kind: 'project', relativeDir: relative(config.projects[0], project),
    }));
  }
  const synced = await attempt(() => syncSources({ ...config, activeAccount: options.activeAccount }, diagnostics));
  const skillDir = synced?.skills;
  if (skillDir) {
    await attempt(async () => {
      for (const [name, source] of await syncedNames(skillDir)) {
        await add(skillDir, name, { kind: 'synced', source });
      }
    });
  }
  const plugins = await attempt(() => discoverPlugins({
    configDir: config.configDir, projectRoot: config.projectRoot,
    enabledPlugins: config.enabledPlugins, syncedDir: synced?.plugins,
  }));
  if (plugins) {
    diagnostics.push(...plugins.diagnostics);
    for (const root of plugins.roots) {
      await attempt(() => scan(root.path, { kind: 'plugin', id: root.id, pluginName: root.name, scope: root.scope }));
    }
  }
  return { candidates, layers: config.layers, diagnostics };
}
