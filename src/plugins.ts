import { readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { directory, json, record } from './files.ts';

type PluginRoot = {
  name: string;
  id: string;
  path: string;
  scope: 'user' | 'project' | 'local' | 'synced';
};

type Candidate = { id: string; scope: PluginRoot['scope']; base: string; installPath: unknown };

const components = ['commands', 'agents', 'hooks', 'mcpServers', 'lspServers', 'outputStyles', 'monitors', 'settings'];
const componentFiles = new Set([
  'commands', 'agents', 'hooks', 'hooks.json', '.mcp.json', 'mcp.json', '.lsp.json',
  'output-styles', 'monitors', 'settings.json',
]);

// Keep installation records inside the cache and synced records inside the selected account.
function below(base: string, path: string) {
  const subpath = relative(base, path);
  const parts = subpath.split(sep);
  if (!subpath || isAbsolute(subpath) || parts.includes('..')) throw new Error('unsafe plugin path');
  return directory(base, ...parts);
}

async function inspect({ id, scope, base, installPath }: Candidate): Promise<PluginRoot> {
  const name = id.split('@', 1)[0]!;
  if (typeof installPath !== 'string' || !installPath || installPath.split(/[\\/]/).includes('..') ||
      isAbsolute(installPath) !== (scope !== 'synced')) throw new Error('unsafe plugin path');
  const root = await below(base, resolve(base, installPath));
  if (!root) throw new Error('missing plugin installation');
  const metadata = await directory(root, '.claude-plugin');
  const manifest = metadata && await json(join(metadata, 'plugin.json'));
  if (manifest) {
    if (manifest.name !== name) throw new Error('invalid or mismatched plugin name');
    const component = components.find(key => Object.hasOwn(manifest, key));
    if (component) throw new Error(`mixed plugin declares ${component}`);
    if (manifest.skills !== undefined) {
      const paths = Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
      if (!paths.length || paths.some(path => typeof path !== 'string' || !/^(?:\.\/)?skills\/?$/.test(path))) {
        throw new Error('unsafe or unsupported skills path');
      }
    }
  }
  const component = (await readdir(root)).find(entry => componentFiles.has(entry));
  if (component) throw new Error(`mixed plugin contains ${component}`);
  const path = await directory(root, 'skills');
  if (!path) throw new Error('missing skills directory');
  return { name, id, path, scope };
}

export async function discoverPlugins(input: {
  configDir: string;
  projectRoot?: string;
  enabledPlugins: Record<string, boolean>;
  syncedDir?: string;
}): Promise<{ roots: PluginRoot[]; diagnostics: string[] }> {
  const roots: PluginRoot[] = [];
  const diagnostics: string[] = [];
  const candidates = new Map<string, Candidate[]>();

  function add(candidate: Candidate) {
    const { id } = candidate;
    if (!/^[\w-][\w.-]*(?:@[\w-][\w.-]*)?$/.test(id)) {
      diagnostics.push('Malformed plugin id');
      return;
    }
    if (!Object.hasOwn(input.enabledPlugins, id) || input.enabledPlugins[id] !== true) {
      diagnostics.push(`${id}: disabled or not explicitly enabled`);
      return;
    }
    const entries = candidates.get(id) ?? [];
    entries.push(candidate);
    candidates.set(id, entries);
  }

  try {
    const plugins = await directory(input.configDir, 'plugins');
    const installed = plugins && await json(join(plugins, 'installed_plugins.json'));
    if (installed && plugins) {
      if (installed.version !== 2 || !record(installed.plugins)) throw new Error('expected version 2 plugins');
      const base = await directory(plugins, 'cache');
      for (const [id, entries] of Object.entries(installed.plugins)) {
        if (!Array.isArray(entries) || !entries.length) {
          diagnostics.push(`${id}: malformed installations`);
          continue;
        }
        for (const entry of entries) {
          if (!record(entry) || (entry.scope !== 'user' && entry.scope !== 'project' && entry.scope !== 'local')) {
            diagnostics.push(`${id}: invalid installation scope`);
            continue;
          }
          if (entry.scope !== 'user') {
            if (typeof entry.projectPath !== 'string' || !isAbsolute(entry.projectPath)) {
              diagnostics.push(`${id}: invalid project path`);
              continue;
            }
            if (!input.projectRoot || resolve(entry.projectPath) !== resolve(input.projectRoot)) continue;
          }
          if (entry.enabled !== undefined && entry.enabled !== true) {
            diagnostics.push(`${id}: disabled or malformed installation`);
            continue;
          }
          if (!base) diagnostics.push(`${id}: missing plugin cache`);
          else add({ id, scope: entry.scope, base, installPath: entry.installPath });
        }
      }
    }
  } catch (error) {
    diagnostics.push(`installed_plugins.json: ${error}`);
  }

  if (input.syncedDir) {
    try {
      const synced = await directory(input.configDir, 'plugins', 'synced');
      const base = synced && await below(synced, input.syncedDir);
      if (!base) throw new Error('missing synced account');
      const manifest = await json(join(base, 'manifest.json'));
      if (!manifest || (!record(manifest.plugins) && !Array.isArray(manifest.plugins))) {
        throw new Error('missing or malformed synced plugins');
      }
      for (const [key, entry] of Object.entries(manifest.plugins)) {
        if (!record(entry)) {
          diagnostics.push('Malformed synced plugin entry');
          continue;
        }
        const id = Array.isArray(manifest.plugins) ? entry.id ?? entry.name : key;
        if (typeof id !== 'string' || (entry.enabled !== undefined && entry.enabled !== true)) {
          diagnostics.push(`${key}: disabled or malformed synced plugin`);
          continue;
        }
        const component = components.find(key => Object.hasOwn(entry, key));
        if (component) {
          diagnostics.push(`${id}: mixed synced plugin declares ${component}`);
          continue;
        }
        const name = id.replace(/@synced$/, '');
        const generation = entry.generation;
        if (generation !== undefined && (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0)) {
          diagnostics.push(`${name}: invalid synced generation`);
          continue;
        }
        // The cache can contain multiple generations. Use only the manifest's selection.
        const folder = generation === undefined ? name : `${name}~g${generation}`;
        const installPath = 'path' in entry ? entry.path : 'installPath' in entry ? entry.installPath : folder;
        add({ id: `${name}@synced`, scope: 'synced', base, installPath });
      }
    } catch (error) {
      diagnostics.push(`synced manifest.json: ${error}`);
    }
  }

  for (const [id, entries] of candidates) {
    if (entries.length !== 1) {
      diagnostics.push(`${id}: ambiguous installations`);
      continue;
    }
    try {
      roots.push(await inspect(entries[0]!));
    } catch (error) {
      diagnostics.push(`${id}: ${error}`);
    }
  }
  return { roots, diagnostics };
}
