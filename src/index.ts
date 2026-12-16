import { homedir } from 'node:os';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { withSkills } from './autocomplete.ts';
import { discover, type Discovery } from './discovery.ts';
import { loadSkill } from './execution.ts';
import type { Actor } from './policy.ts';
import { buildRegistry } from './registry.ts';

const tool = 'claude_skill';

// Other extensions may add native resources *after* session_start. Reconcile names
// lazily without re-reading Claude files or changing policy mid-session.
function sessionRegistry(pi: ExtensionAPI, discovery: Discovery) {
  let previous: string | undefined;
  let registry: ReturnType<typeof buildRegistry>;
  return () => {
    const native = pi.getCommands().filter(c => c.name.startsWith('skill:')).map(c => c.name.slice(6));
    const key = JSON.stringify(native);
    if (previous !== key) {
      registry = buildRegistry(discovery, native);
      previous = key;
    }
    return registry;
  };
}

export default function claudeFork(pi: ExtensionAPI) {
  let current: ReturnType<typeof sessionRegistry> | undefined;

  pi.on('session_shutdown', () => { current = undefined; });
  pi.on('session_start', async (_event, ctx) => {
    current = undefined;
    const trusted = ctx.isProjectTrusted();
    const discovery = await discover({
      cwd: ctx.cwd, home: homedir(), configDir: process.env.CLAUDE_CONFIG_DIR, trusted,
    });
    const snapshot = sessionRegistry(pi, discovery);
    current = () => {
      if (ctx.isProjectTrusted() !== trusted) throw new Error('Project trust changed; reload required');
      return snapshot();
    };
    const active = current;
    ctx.ui.addAutocompleteProvider(provider => withSkills(provider, () => {
      if (current !== active || pi.getSettings().enableSkillCommands === false) return [];
      return active().userNames;
    }));
  });

  async function invoke(ctx: ExtensionContext, actor: Actor, name: string, args: string, signal?: AbortSignal) {
    const registry = current?.();
    if (!registry) throw new Error('No active registry');
    const { entry, decision } = registry.resolve(name, actor);
    if (decision === 'unowned') return undefined;
    if (!entry || decision === 'deny') throw new Error('Unavailable');
    if (decision === 'ask') {
      if (!ctx.hasUI || !await ctx.ui.confirm('Claude Fork', `Allow ${actor} to invoke ${entry.canonical}?\n${JSON.stringify(args)}`, { signal })) {
        throw new Error('Confirmation required');
      }
    }
    signal?.throwIfAborted();
    if (current?.() !== registry) throw new Error('Session changed');
    const instructions = await loadSkill(entry.candidate, args);
    signal?.throwIfAborted();
    if (current?.() !== registry) throw new Error('Session changed');
    if (entry.policy.warnings.length) {
      ctx.ui.notify(`Claude Fork (${entry.canonical}): ${entry.policy.warnings.join('; ')}`, 'warning');
    }
    return instructions;
  }

  pi.on('input', async (event, ctx) => {
    if (event.source === 'extension') return { action: 'continue' };
    const match = /^\/skill:(\S+)\s*([\s\S]*)$/.exec(event.text);
    if (!match || pi.getCommands().some(c => c.name === `skill:${match[1]}`)) return { action: 'continue' };
    try {
      const text = await invoke(ctx, 'user', match[1], match[2]);
      if (text === undefined) return { action: 'continue' };
      return { action: 'transform', text, images: event.images };
    } catch {
      // Throwing from input lets Pi process the original command. Consume it instead.
      ctx.ui.notify('Claude Fork: skill unavailable, changed, or not approved. Try /reload if files changed.', 'warning');
      return { action: 'handled' };
    }
  });

  pi.on('before_agent_start', event => {
    const { sections, selectedTools } = event.systemPromptOptions;
    if (!selectedTools.includes(tool)) return;
    const listing = current?.().agentListing;
    if (!listing?.length) return;
    sections.claude_skills = [
      'Use claude_skill to load a listed Claude skill by name when needed:',
      ...listing.map(item => 'description' in item ? `${item.name}: ${item.description}` : item.name),
    ].join('\n');
  });

  pi.registerTool({
    name: tool,
    label: 'Claude skill',
    description: 'Load instructions for a listed Claude skill. Does not execute scripts.',
    parameters: Type.Object({ name: Type.String(), args: Type.Optional(Type.String()) }),
    async execute(_id, { name, args }, signal, _update, ctx) {
      try {
        const text = await invoke(ctx, 'agent', name, args ?? '', signal);
        if (text !== undefined) return { content: [{ type: 'text', text }], details: {} };
      } catch {
        signal?.throwIfAborted();
      }
      // Use the same result for unknown and restricted names; don't disclose paths.
      throw new Error('Claude skill unavailable or not approved');
    },
  });
}
