import { dirname, join, resolve } from 'node:path';
import { directory, json, record, stat } from './files.ts';

export interface DiscoveryOptions {
  cwd: string;
  trusted: boolean;
  home: string;
  /** Supply CLAUDE_CONFIG_DIR here when set. */
  configDir?: string;
  /** Optional verified account directory name, never an authentication token. */
  activeAccount?: string;
}

export interface Layer {
  scope: 'user' | 'project' | 'local';
  path: string;
  values: Record<string, unknown>;
}

// A .git file marks a worktree boundary just as a .git directory does.
async function ancestors(cwd: string) {
  const paths = [];
  for (let path = cwd; ; path = dirname(path)) {
    paths.push(path);
    const marker = await stat(join(path, '.git'));
    if (marker?.isFile() || marker?.isDirectory()) return paths.reverse();
    if (dirname(path) === path) return [cwd];
  }
}

export async function sources(options: DiscoveryOptions) {
  const cwd = resolve(options.cwd);
  const configDir = resolve(options.configDir || join(options.home, '.claude'));
  const projects = options.trusted ? await ancestors(cwd) : [];
  const projectRoot = projects[0] as string | undefined;
  const layers: Layer[] = [];
  const enabledPlugins: Record<string, boolean> = Object.create(null);
  let syncSkills = true;
  let syncPlugins = true;

  async function layer(scope: Layer['scope'], path: string) {
    const settings = await json(path);
    if (!settings) return;
    const values: Record<string, unknown> = {};
    for (const key of ['skillOverrides', 'enabledPlugins', 'permissions']) {
      if (!(key in settings)) continue;
      const section = settings[key];
      if (!record(section)) throw new Error(`Invalid ${key} in ${path}`);
      if (key !== 'permissions') {
        values[key] = section;
        continue;
      }
      const permissions: Record<string, string[]> = {};
      for (const action of ['allow', 'ask', 'deny']) {
        const rules = section[action];
        if (rules === undefined) continue;
        if (!Array.isArray(rules) || rules.some(rule => typeof rule !== 'string')) {
          throw new Error(`Invalid permissions.${action} in ${path}`);
        }
        permissions[action] = rules.map(rule => rule.trim()).filter(rule => /^Skill(?:$|\s|\()/.test(rule));
      }
      values.permissions = permissions;
    }
    if (record(settings.enabledPlugins)) {
      for (const [id, enabled] of Object.entries(settings.enabledPlugins)) {
        if (typeof enabled !== 'boolean') throw new Error(`Invalid plugin switch in ${path}`);
        enabledPlugins[id] = enabled;
      }
    }
    if (scope !== 'project') {
      for (const key of ['syncClaudeAiSkills', 'syncClaudeAiPlugins']) {
        if (!(key in settings)) continue;
        if (typeof settings[key] !== 'boolean') throw new Error(`Invalid ${key} in ${path}`);
        values[key] = settings[key];
        if (key === 'syncClaudeAiSkills') syncSkills = settings[key];
        else syncPlugins = settings[key];
      }
    }
    layers.push({ scope, path, values });
  }

  await layer('user', join(configDir, 'settings.json'));
  if (projectRoot) {
    const projectConfig = await directory(projectRoot, '.claude');
    if (projectConfig && projectConfig !== configDir) {
      await layer('project', join(projectConfig, 'settings.json'));
    }
    if (projectConfig && (projectConfig !== configDir || cwd === projectRoot)) {
      await layer('local', join(projectConfig, 'settings.local.json'));
    }
  }
  return { configDir, projects, projectRoot, layers, enabledPlugins, syncSkills, syncPlugins };
}
