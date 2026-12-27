# Claude Compat — architecture (`pi-claude-compat`)

## Why not register every Claude directory with Pi?

Pi's `resources_discover` adds resources. It cannot remove them later in that discovery pass, represent all Claude visibility states, or recover discarded duplicates. Native expansion appends arguments rather than performing Claude substitutions. Registering everything and filtering only autocomplete would leave typed commands and other discovery surfaces inconsistent.

**Decision:** maintain an in-memory Claude registry referencing original paths. Do not add Claude directories to Pi's native loader. Implement `/<name>` and `/skill:<name>` input and interactive completion through public extension events. This preserves native Pi ownership and avoids temporary skill files. Claude entries therefore do not appear as native skills in startup listings, `pi.getCommands()` or RPC `get_commands`.

## Components

1. **Source readers** return original paths, scope, identity, manifest evidence and metadata. Separate personal, trusted ancestor, cached sync, and plugin readers. Use active installation metadata, not cache directory names alone. Reject mixed plugins based on manifest declarations and auto-discovered components; supporting files inside skills are allowed. `src/sync.ts` uses a single available account cache and skips ambiguous caches with a diagnostic. The Pi adapter supplies no active-account selector. A nonempty `.last-complete-round` and valid manifest are a completion heuristic, not proof of account identity or freshness.
2. **Settings reader** returns ordered layers with provenance, not a flattened object. Keep resolution pure. `src/sources.ts` reads user, trusted project and local settings in that order. [Home-local settings](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust) apply only at home. There is no writer or extension settings file.
3. **Resolver** computes canonical identity before applying Pi aliases. Map unambiguous short synced aliases and qualified names to one entry, preferring the short name for display. Keep user invocation, agent listing detail, agent invocation, permission checks and compatibility separate. `src/policy.ts` intersects frontmatter and overrides. Skill rules combine across layers (deny, ask, allow). Restrictions cover both actors and aliases regardless of arguments; unsupported restrictive patterns block invocation. This is conservative, not a claim of complete Claude parity. Never override a native Pi command.
4. **Registry** indexes immutable per-session snapshots and diagnostics. Replace on reload/session change. Gate project reads on Pi trust before accessing files. Validate invocation against the current snapshot and source path. Fail closed on stale/ambiguous state; keep independent valid sources usable.
5. **Pi adapter** augments the agent prompt without replacing native entries. Render name-only entries separately. Provide `claude_skill` for policy-checked, on-demand loading, argument substitution and permission prompts. Do not enumerate hidden entries in the tool schema or rely on generic file reads for these checks. Intercept only owned names via `input`, with or without `skill:`, transform eligible calls and explicitly return `handled` for blocked calls or errors. Registered extension commands run earlier; detect conflicts rather than assuming interception. Commands and templates that Pi already owns keep their names. Add eligible interactive completions via `ctx.ui.addAutocompleteProvider`: offer the short form, or `skill:<name>` when Pi owns the short one, and rank exact matches first because Enter runs the first item.
6. **Inspector** (`/claude-skills`) consumes the same registry and invocation service. Keep preview text out of agent context. Render content as data, never evaluate it. Only the first list column shrinks in narrow terminals. Native Pi skills independently configured to point at Claude files remain outside the extension's control; report duplicate paths.

## Verification boundaries

`test/extension.test.mjs` checks the provider-bound prompt, not `session.systemPrompt`, which reverts after a turn. `test/side-effects.test.mjs` checks temporary directory snapshots and guards process and network calls during extension handling. `test/smoke.py` exercises installation, interactive preview and removal in a real offline Pi terminal. See [development commands](../README.md#development). TypeScript uses `skipLibCheck` because Pi 1.10.0's model declarations import JSON without NodeNext attributes; with Pi 1.12.0 the check also passes without it.

## Investigation evidence

Local Claude Code 2.1.322: synced skills live beneath an account-specific directory with a `manifest.json` containing `skills` records. Synced plugins use a separate tree and manifest; component files can exist even when the manifest omits them. Installed plugin metadata uses `installed_plugins.json` version 2 with scoped installation records. User-local `settings.local.json` contains qualified synced skill overrides. No account identifiers or user file contents are needed in fixtures.

Pi 1.12.0 references relative to the installed package (verify against future versions):

- `dist/core/resource-loader.js:345–361`, `dist/core/skills.js:321–357`: additive discovery and duplicate handling.
- `dist/core/agent-session.js:1731–1743,1773–1842,1876–1929`, `dist/core/extensions/runner.js:1216–1250`: command ordering, expansion, input error handling.
- `dist/core/extensions/types.d.ts:167,264,771–777`, `dist/core/system-prompt.js:117–127`: completion, trust and prompt integration.
- `dist/modes/rpc/rpc-mode.js:551–578`: native RPC command enumeration.

Claude references: [skills](https://code.claude.com/docs/en/skills), [settings](https://code.claude.com/docs/en/settings), [permissions](https://code.claude.com/docs/en/permissions). Local storage formats are implementation details; test unknown versions explicitly.
