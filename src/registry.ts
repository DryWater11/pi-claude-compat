import type { Candidate, Discovery } from './discovery.ts';
import { compileRules, resolvePolicy, type Actor, type Identity } from './policy.ts';

interface Assignment extends Identity {
  conflict?: string;
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(value);
}

function assignNames(candidates: Candidate[], native: Set<string>) {
  const entries: Assignment[] = [];
  const groups = new Map<string, Assignment[]>();
  for (const candidate of candidates) {
    const { origin, metadata, name } = candidate;
    const declared = origin.kind === 'synced' || !('name' in metadata) ? name : metadata.name;
    if (!validName(declared) || (origin.kind !== 'plugin' && /^(synced|anthropic-skills)$/i.test(declared))) {
      entries.push({ candidate, canonical: name, names: [], conflict: 'Invalid or reserved skill name' });
      continue;
    }
    let canonical = declared;
    if (origin.kind === 'plugin') canonical = `${origin.pluginName}:${declared}`;
    // Claude Code and its settings use this namespace for every synced skill, whatever its manifest source.
    if (origin.kind === 'synced') canonical = `anthropic-skills:${name}`;
    if (origin.kind === 'project' && origin.relativeDir) {
      const parts = origin.relativeDir.split(/[\\/]/);
      if (!parts.every(validName)) {
        entries.push({ candidate, canonical, names: [], conflict: 'Unsupported project namespace' });
        continue;
      }
      canonical = `${parts.join('/')}:${declared}`;
    }
    if (origin.kind !== 'synced' && /^anthropic-skills:/i.test(canonical)) {
      entries.push({ candidate, canonical, names: [], conflict: 'Reserved synced namespace' });
      continue;
    }
    const entry: Assignment = { candidate, canonical, names: [] };
    entries.push(entry);
    const group = groups.get(canonical) ?? [];
    group.push(entry);
    groups.set(canonical, group);
  }

  // Reserve every real name before allocating fallbacks, even for disabled skills.
  const reserved = new Set([...native, ...groups.keys()]);
  for (const [canonical, group] of groups) {
    const rank = (entry: Assignment) => {
      const kind = entry.candidate.origin.kind;
      return kind === 'personal' ? 0 : kind === 'synced' ? 2 : 1;
    };
    group.sort((a, b) => rank(a) - rank(b));
    const first = group[0];
    if (group.length > 1 && rank(first) === rank(group[1])) {
      for (const entry of group) entry.conflict = `Ambiguous Claude name: ${canonical}`;
      continue;
    }
    for (const entry of group.slice(1)) entry.conflict = `Shadowed by ${first.candidate.origin.kind} skill`;
    if (native.has(canonical)) {
      const fallback = `claude:${canonical}`;
      if (reserved.has(fallback)) {
        first.conflict = `Occupied fallback: ${fallback}`;
        continue;
      }
      first.names.push(fallback);
      reserved.add(fallback);
    } else first.names.push(canonical);
  }
  for (const entry of entries) {
    const { candidate, names } = entry;
    if (entry.conflict || candidate.origin.kind !== 'synced' || reserved.has(candidate.name)) continue;
    names.unshift(candidate.name);
    reserved.add(candidate.name);
  }
  return entries;
}

/** Native names are supplied without the /skill: prefix. Never intercept those commands. */
export function buildRegistry(discovery: Discovery, nativeNames: Iterable<string> = []) {
  const native = new Set(nativeNames);
  const rules = compileRules(discovery.layers);
  const entries = assignNames(discovery.candidates, native).map(identity => ({
    ...identity, policy: resolvePolicy(identity, discovery.layers, rules),
  }));
  const routes = new Map<string, typeof entries[number]>();
  const blocked = new Set<string>();
  for (const entry of entries) {
    for (const name of entry.names) routes.set(name, entry);
    if (entry.conflict && !native.has(entry.canonical)) blocked.add(entry.canonical);
  }
  function resolve(name: string, actor: Actor) {
    const entry = routes.get(name);
    if (!entry) return { decision: blocked.has(name) ? 'deny' as const : 'unowned' as const };
    return { entry, decision: entry.policy.decide(actor, name) };
  }
  const userNames = [...routes.keys()].filter(name => resolve(name, 'user').decision !== 'deny');
  // Project a minimal model-facing view; do not accidentally serialize registry metadata.
  const agentListing = entries.flatMap(entry => {
    if (entry.policy.listing === 'hidden') return [];
    const name = entry.names.includes(entry.canonical) ? entry.canonical : entry.names[0];
    const description = entry.candidate.metadata.description;
    if (entry.policy.listing === 'name-only' || typeof description !== 'string') return [{ name }];
    return [{ name, description: description.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replaceAll('<', '&lt;').replaceAll('>', '&gt;') }];
  });
  return { entries, userNames, agentListing, resolve, diagnostics: [...discovery.diagnostics, ...rules.errors] };
}
