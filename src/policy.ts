import type { Candidate } from './discovery.ts';
import { record } from './files.ts';
import type { Layer } from './sources.ts';

export type Actor = 'user' | 'agent';
export type Decision = 'allow' | 'ask' | 'deny';
type Listing = 'full' | 'name-only' | 'hidden';
export interface Identity {
  candidate: Candidate;
  canonical: string;
  /** All assigned invocation names, including Pi collision fallbacks. */
  names: string[];
}

interface Rule {
  action: Decision;
  raw: string;
  path: string;
  target: string;
  namespace: boolean;
}

// Permission lists combine across scopes. Allow is not an allowlist and never
// overrides an ask or deny. Unknown restrictive syntax must not silently pass.
export function compileRules(layers: Layer[]) {
  const rules: Rule[] = [];
  const errors: string[] = [];
  for (const action of ['deny', 'ask', 'allow'] as const) {
    for (const { path, values } of layers) {
      if (!record(values.permissions)) continue;
      const list = values.permissions[action];
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        const match = /^Skill(?:\(([^()*\s]+|\*)( \*)?\))?$/.exec(raw);
        if (!match) {
          if (action !== 'allow') errors.push(`Unsupported Skill ${action} rule in ${path}`);
          continue;
        }
        const target = match[1] ?? '*';
        const rule = { action, raw, path, target, namespace: !!match[2] };
        rules.push(rule);
        // `skill:` can be either a parameter selector or a literal plugin name.
        // Keep both restrictive interpretations so neither route bypasses it.
        if (action !== 'allow' && target.startsWith('skill:')) {
          rules.push({ ...rule, target: target.slice('skill:'.length) });
        }
      }
    }
  }
  return { rules, errors };
}

function permissionMatches(rule: Rule, identity: Identity, invoked: string) {
  const { candidate, canonical, names } = identity;
  const targets = new Set([canonical, invoked]);
  if (rule.action !== 'allow') {
    for (const alias of names) targets.add(alias);
    if (typeof candidate.metadata.name === 'string') targets.add(candidate.metadata.name);
    if (candidate.origin.kind !== 'plugin') {
      targets.add(candidate.name);
      targets.add(canonical.split(':').at(-1)!);
    }
    if (candidate.origin.kind === 'synced') targets.add(`${candidate.name}:${candidate.name}`);
  }
  // Match the whole identity regardless of arguments, never a partial namespace.
  return rule.target === '*' || targets.has(rule.target) ||
    (rule.namespace && [...targets].some(name => name.startsWith(`${rule.target}:`)));
}

export function resolvePolicy(identity: Identity, layers: Layer[], compiled: ReturnType<typeof compileRules>) {
  const { candidate, canonical } = identity;
  const { metadata } = candidate;
  const warnings: string[] = [];
  const blocks = [...compiled.errors];
  const overrides: { path: string; value: string }[] = [];
  if (candidate.origin.kind !== 'plugin') {
    for (const { path, values } of layers) {
      const map = values.skillOverrides;
      if (!record(map) || !Object.hasOwn(map, canonical)) continue;
      const value = map[canonical];
      if (typeof value !== 'string' || !['on', 'off', 'name-only', 'user-invocable-only'].includes(value)) {
        blocks.push(`Invalid skill override in ${path}`);
      } else overrides.push({ path, value });
    }
  }
  const override = overrides.at(-1)?.value ?? 'on';
  for (const key of ['disable-model-invocation', 'user-invocable']) {
    if (key in metadata && typeof metadata[key] !== 'boolean') blocks.push(`Invalid ${key}`);
  }
  for (const key of Object.keys(metadata)) {
    if (['context', 'agent', 'hooks', 'paths', 'disallowed-tools'].includes(key) ||
        /permission|restrict|forbidden|denied|^deny-|^require.*tool/i.test(key)) {
      blocks.push(`Unsupported restriction or execution feature: ${key}`);
    }
  }
  if (candidate.shellExpansion) blocks.push('Embedded shell expansion is unsupported');
  if ('allowed-tools' in metadata) warnings.push('Tool pre-approval ignored; Pi permissions are unchanged');
  if ('model' in metadata && metadata.model !== 'inherit') warnings.push('Model selection ignored');
  if ('effort' in metadata) warnings.push('Effort selection ignored');

  // Settings can narrow access, not undo restrictive frontmatter.
  const user = override !== 'off' && metadata['user-invocable'] !== false;
  const agent = override !== 'off' && override !== 'user-invocable-only' && metadata['disable-model-invocation'] !== true;
  function permission(invoked: string) {
    return compiled.rules.find(rule => permissionMatches(rule, identity, invoked));
  }
  function decide(actor: Actor, invoked: string): Decision {
    if (!identity.names.includes(invoked) || blocks.length || !(actor === 'user' ? user : agent)) return 'deny';
    return permission(invoked)?.action ?? 'allow';
  }
  const primary = identity.names[0] ?? canonical;
  const listing: Listing = decide('agent', primary) === 'deny' ? 'hidden' : override === 'name-only' ? 'name-only' : 'full';
  return { overrides, override, warnings, blocks, listing, permission, decide };
}
