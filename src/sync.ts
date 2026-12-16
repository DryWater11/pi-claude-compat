import { join } from 'node:path';
import { component, directory, folders, json, record, text } from './files.ts';

interface SyncInput {
  configDir: string;
  syncSkills: boolean;
  syncPlugins: boolean;
  activeAccount?: string;
}

export async function syncSources(input: SyncInput, diagnostics: string[]) {
  const skills = input.syncSkills ? await directory(input.configDir, 'skills', 'synced') : undefined;
  const plugins = input.syncPlugins ? await directory(input.configDir, 'plugins', 'synced') : undefined;
  const accounts = new Set<string>();
  for (const root of [skills, plugins]) {
    if (root) for (const name of await folders(root)) accounts.add(name);
  }
  const account = input.activeAccount ?? (accounts.size === 1 ? [...accounts][0] : undefined);
  if (!account || !accounts.has(account)) {
    if (accounts.size) diagnostics.push('Cannot select an active synced account; skipping synced sources');
    return {};
  }

  async function completed(root: string | undefined) {
    if (!root || !account) return;
    const dir = await directory(root, account);
    if (!dir) return;
    // Observed Claude 2.1.322 layout. Never infer completion from cached folders alone.
    if (!(await text(join(dir, '.last-complete-round')))?.trim()) {
      diagnostics.push(`Incomplete sync under ${root}`);
      return;
    }
    return dir;
  }
  return { skills: await completed(skills), plugins: await completed(plugins) };
}

export async function syncedNames(dir: string) {
  const manifest = await json(join(dir, 'manifest.json'));
  if (!Array.isArray(manifest?.skills)) throw new Error('Missing or malformed synced skill manifest');
  const names = new Map<string, string>();
  for (const row of manifest.skills) {
    if (!record(row) || !component(row.name) || names.has(row.name) || !component(row.source)) {
      throw new Error('Invalid or duplicate synced skill entry');
    }
    names.set(row.name, row.source);
  }
  return names;
}
