import type { buildRegistry } from './registry.ts';

export type Entry = ReturnType<typeof buildRegistry>['entries'][number];
export const sources = ['all', 'personal', 'project', 'synced', 'plugin'] as const;
export const visibilities = ['all', 'on', 'name-only', 'user-only', 'agent-only', 'off', 'blocked', 'shadowed'] as const;

function effective({ names, canonical, conflict, policy }: Entry) {
  const name = names[0] ?? canonical;
  const user = policy.decide('user', name);
  const agent = policy.decide('agent', name);
  const permission = policy.permission(name);
  let visibility: typeof visibilities[number];
  if (conflict) visibility = 'shadowed';
  else if (policy.blocks.length || permission?.action === 'deny') visibility = 'blocked';
  else if (user === 'deny') visibility = agent === 'deny' ? 'off' : 'agent-only';
  else if (agent === 'deny') visibility = 'user-only';
  else visibility = policy.listing === 'name-only' ? 'name-only' : 'on';
  return { visibility, user, agent, permission };
}

function description({ candidate }: Entry) {
  const value = candidate.metadata.description;
  return typeof value === 'string' ? value : '';
}

export function filterEntries(entries: Entry[], query: string, source: string, visibility: string): Entry[] {
  const needle = query.trim().toLowerCase();
  return entries.filter(entry => {
    if (source !== 'all' && entry.candidate.origin.kind !== source) return false;
    if (visibility !== 'all' && effective(entry).visibility !== visibility) return false;
    return !needle || [entry.canonical, entry.candidate.name, ...entry.names, description(entry)]
      .some(value => value.toLowerCase().includes(needle));
  });
}

function hasFallback(entry: Entry) {
  return entry.names.includes(`claude:${entry.canonical}`);
}

export function status(entry: Entry): string {
  const { visibility, user, agent } = effective(entry);
  const labels: string[] = [visibility];
  if (user === 'ask' || agent === 'ask') labels.push('ask');
  if (hasFallback(entry)) labels.push('fallback');
  if (entry.policy.warnings.length) labels.push('warning');
  return labels.join(' · ');
}

function sourceLabel({ candidate: { origin } }: Entry) {
  switch (origin.kind) {
    case 'personal': return 'personal';
    case 'project': return `project (${origin.relativeDir || 'root'})`;
    case 'synced': return `synced (${origin.source})`;
    case 'plugin': return `plugin ${origin.pluginName} (${origin.id}, ${origin.scope})`;
  }
}

/** User-facing evidence only; not an agent listing or an invocation decision. */
export function details(entry: Entry): string[] {
  const { candidate, canonical, names, policy, conflict } = entry;
  const { visibility, user, agent, permission } = effective(entry);
  const [primary, ...aliases] = names;
  const lines = [
    `Description: ${description(entry) || '(none)'}`,
    `Source: ${sourceLabel(entry)}`,
    `Path: ${candidate.file}`,
    `Canonical name: ${canonical}`,
    `Command: ${primary ? `/${primary}` : 'unavailable'}`,
  ];
  if (primary) lines.push(`Aliases: ${[`skill:${primary}`, ...aliases].map(name => `/${name}`).join(', ')}`);
  if (hasFallback(entry)) lines.push(`Conflict: Native Pi owns /skill:${canonical}; using Claude fallback`);
  if (conflict) lines.push(`Conflict: ${conflict}`);
  lines.push(`Visibility: ${visibility}`, `User: ${user}`, `Agent: ${agent} (listing: ${policy.listing})`);
  if (candidate.origin.kind === 'plugin') lines.push('Plugin enabled; skillOverrides do not apply');
  else {
    lines.push(`Override: ${policy.override}${policy.overrides.length ? '' : ' (default)'}`);
    for (const { value, path } of policy.overrides) lines.push(`skillOverrides: ${value} from ${path}`);
  }
  for (const key of ['user-invocable', 'disable-model-invocation']) {
    const value = candidate.metadata[key];
    if (typeof value === 'boolean') lines.push(`Frontmatter: ${key}: ${value}`);
  }
  if (permission) lines.push(`Permission: ${permission.action} ${permission.raw} from ${permission.path}`);
  for (const reason of policy.blocks) lines.push(`Blocked: ${reason}`);
  for (const warning of policy.warnings) lines.push(`Warning: ${warning}`);
  return lines;
}
