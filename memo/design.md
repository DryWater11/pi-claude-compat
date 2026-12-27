# Claude Compat — Claude skills for Pi

Repository and package: `pi-claude-compat`, public on [GitHub](https://github.com/DryWater11/pi-claude-compat) under the MIT licence. Inspector: `/claude-skills`. Build an installable TypeScript Pi extension, without patching Pi or requiring Claude Code to run. Claude owns the skills and configuration; Pi consumes them in place. Native Pi skills remain independent.

## v1 scope

- Load personal `~/.claude/skills/`, locally cached Claude.ai skills under `skills/synced/`, trusted project `.claude/skills/` from the working directory up to the repository root, and enabled, installed **skill-only** plugins. Honor `CLAUDE_CONFIG_DIR`. No recursive search into unrelated projects. Outside a repository, default to the working directory only.
- Read user `settings.json` and trusted project `settings.json` and `settings.local.json`. Home `~/.claude/settings.local.json` applies only when starting in the home directory, never globally. Relevant fields: `skillOverrides`, `enabledPlugins`, and `Skill` permission rules. Respect Pi project trust for both settings and skills. Report effective policy and its sources. Refresh at startup and `/reload`; prevent stale project state across session changes.
- Use `/<name>` for eligible skills, and accept `/skill:<name>`. Native Pi wins conflicts: use the prefixed form when a command or template owns `/<name>`, and offer the Claude skill as `/claude:<name>` when a native skill has the same name, without bypassing restrictions. Follow Claude naming and precedence among Claude sources, including personal over same-named root project skills, qualified nested names, `anthropic-skills:pdf` for all synced skills, and `plugin:skill` for plugin skills. Never silently replace an existing fallback name.
- No writing, copying, migration, symlinking into Pi, or editing UI. Linked skill folders (symlinks and Windows junctions) are not followed; keep a real copy in Claude's folder. This is a guarantee about the extension, not a filesystem sandbox for Pi tools. Any change to this boundary requires separate approval.

## Visibility contract

| Effective state | Agent listing | Explicit user invocation |
| --- | --- | --- |
| on | name and description | yes |
| name-only | name without description or body | yes |
| user-invocable-only (user-only) | absent; no agent invocation | yes |
| off | absent; no agent invocation | no, including typed commands |
| agent-only (`user-invocable: false`) | eligible for agent use | no |

Apply frontmatter (`disable-model-invocation`, `user-invocable`), applicable settings, and permission rules according to Claude semantics. Plugin skills follow plugin enablement rather than `skillOverrides`. Separate discovery from permission to invoke. Reject unsupported restrictions rather than silently weakening them. Visibility refers to the extension's catalog and invocation paths, not arbitrary file access.

## User experience

`/claude-skills` opens an interactive, keyboard-accessible list with name/description search, source and visibility filters, and status for disabled, conflicting, or incompatible entries. Rows are aligned in columns; long names are shortened so status and source stay visible. Inspect description, original path, source, command, effective settings with provenance, compatibility warnings, and a read-only `SKILL.md` preview. Invoke eligible skills with arguments through the same checks as typed commands. Inspection is not invocation. Never preview untrusted project content.

Support portable Markdown instructions, `$ARGUMENTS`, positional arguments, `${CLAUDE_SKILL_DIR}`, and supporting files relative to the original skill directory. Do not automatically execute embedded shell expansions. As in Claude Code, an inline expansion counts only at the start of a line or after whitespace, so text such as `#VALUE!` does not block a skill. Warn about advisory incompatibilities; block execution when required semantics cannot be preserved. Never grant tools or permissions from a skill.

## Out of scope

Mixed plugins, legacy `.claude/commands/`, MCP, hooks, agents, Claude runtime emulation, dynamic nested discovery on file access, network sync, authentication, installation, file watchers, managed enterprise policy, remote configuration, and extension-owned settings. No changes to Pi core.

## Agreed integration decisions

- Use an independent in-memory registry and interactive autocomplete. Claude entries need not appear in Pi's native startup listing or RPC `get_commands`.
- Prefer short synced names in the UI. Accept both `/pdf` and `/anthropic-skills:pdf` when unambiguous. Omit conflicting short aliases and use the canonical name for policy checks. The canonical name is `anthropic-skills:<name>` for every synced skill, whatever its manifest source, because Claude's `skillOverrides` use it.
- Agents invoke eligible entries via `claude_skill`. For name-only entries expose only the canonical name, not descriptions, paths or bodies. Load instructions on demand after checking policy.
- Use only local, non-credential evidence for synced sources. The current reader accepts a single account cache with a completion marker and valid manifest; it cannot verify the signed-in account. Never merge accounts. If multiple caches exist and selection is ambiguous, skip synced skills and plugins and explain why.
- Warn on unsupported `model` preferences; ignore unknown advisory metadata. Never elevate permissions via `allowed-tools`. Block required fork isolation, agent delegation or embedded shell expansion when unsupported, and block unknown permission restrictions. Keep blocked entries inspectable with reasons.

See [ARCHITECTURE.md](ARCHITECTURE.md) for implementation decisions and [PLAN.md](PLAN.md) for open goals.
