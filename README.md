# Claude Compat

Use locally installed Claude skills in Pi without importing them into Pi's skill directories. Claude Compat is a TypeScript extension, not a fork of Pi. It builds a read-only, in-memory catalog and loads instructions from the original `SKILL.md` when you invoke a skill.

Tested with **Pi 1.12.0** and Node 24.11.1 on Windows 11, and earlier with Pi 1.10.0 and Node 26.2.0 on Linux. The package requires Node ≥22.19. The local cache reader targets the layout observed in Claude Code 2.1.322; Claude Code does not need to be running. It installs from GitHub; there is no npm package.

## Install

```sh
pi install git:github.com/DryWater11/pi-claude-compat
pi update git:github.com/DryWater11/pi-claude-compat
pi remove git:github.com/DryWater11/pi-claude-compat
```

These install, update and uninstall it. Start a new Pi session afterwards, then enter `/claude-skills`.

## Run from a checkout

From this checkout, with Pi on your PATH:

```sh
npm ci
pi -e .
```

Enter `/claude-skills`. To try it in a different project, launch Pi there with `pi -e /absolute/path/to/pi-claude-compat`. The working directory and Pi's trust decision determine which project skills are visible. `-e` is for one session.

To install the checkout itself instead of the GitHub version, run the following from the checkout after `npm ci`:

```sh
pi install "$PWD"
pi list
```

Start a new Pi session without `-e`. Keep the checkout and its dependencies in place. To uninstall, run `pi remove "$PWD"` from the same checkout and restart Pi. These are [Pi package commands](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md): they change Pi's package settings, not Claude's configuration. Use `--local` with both install and remove from the target project, specifying the absolute checkout path, for a project-only installation.

## Browse and invoke

| In `/claude-skills` | Action |
| --- | --- |
| `/` | Search names, aliases and descriptions. Submit an empty query to clear. |
| `s` / `v` | Cycle source / visibility filters. Cycle back to `all` to reset. |
| `d` | Show discovery diagnostics and duplicate native paths. |
| ↑ / ↓ / Page Up / Page Down | Select or scroll. |
| Enter | View origin, path, command, permissions, settings sources and compatibility. |
| `p` in details | Preview raw `SKILL.md` as text, without substitutions or sending it to the model. |
| `r` in details | Invoke an eligible skill. Enter optional arguments and press Enter to submit a user message. |
| Esc | Cancel or go back. |

You can also type `/review src/` directly. The longer `/skill:review` works too, and is the one to use when Pi has its own command or prompt template called `review`. A native Pi skill called `review` keeps `/skill:review`; the Claude one becomes `/claude:review`. If that fallback is occupied, the conflicting Claude entry is unavailable. Personal skills win over same-named root project skills. Nested project names include the relative directory, e.g. `/apps/web:review`. Plugins use `/plugin:skill`. For synced skills, `/pdf` and `/anthropic-skills:pdf` share policy, set in `skillOverrides` under `anthropic-skills:pdf`; the short alias is omitted on conflict.

Run `/reload` after changing settings, installing skills or updating caches. Discovery and policy are snapshots, not file watchers. Body-only edits are read at invocation; changed metadata, missing files and unsafe paths can prevent loading until corrected and reloaded.

## Visibility and trust

| State | Agent catalog and `claude_skill` | User invocation |
| --- | --- | --- |
| `on` | Name and description; callable | Yes |
| `name-only` | Name only; callable | Yes |
| `user-invocable-only` | Hidden; not callable | Yes |
| `off` | Hidden; not callable | No |
| Agent-only (`user-invocable: false`) | Callable if otherwise allowed | No |

Frontmatter and `skillOverrides` can further restrict access. `disable-model-invocation: true` prevents agent use. `Skill` permission rules apply to both routes: deny beats ask, then allow. `ask` requires approval; no approval means no invocation. Restrictive rules are matched conservatively across aliases and arguments. Plugins follow `enabledPlugins`, not `skillOverrides`.

**Read-only is not a sandbox.** Invocation sends instructions, arguments and directory context to the model through Pi. Review unfamiliar skills before invoking them. Claude Compat itself does not execute scripts, grant tools, copy skills or write Claude settings. Pi tools, other extensions and native skills independently configured to read the same files are outside this policy.

## What is discovered

- Personal skills under `~/.claude/skills/`, or the corresponding `CLAUDE_CONFIG_DIR` location, and user `settings.json`.
- In trusted projects only, `.claude/skills/` from the working directory up to the nearest Git root (including worktrees). Outside Git, only the working directory. Project-root `.claude/settings.local.json` overrides shared `.claude/settings.json`, then user settings, per key. Permission lists combine. Home `~/.claude/settings.local.json` is **not** a global override; it applies when starting in the home directory itself.
- Locally synced skills and plugins with a completed round marker and manifest. This is a cache-layout heuristic, not a sync service. Multiple account caches are skipped rather than merged. No credentials, authentication or network sync. Applicable `syncClaudeAiSkills: false` and `syncClaudeAiPlugins: false` disable cache use.
- Explicitly enabled skill-only plugins from supported v2 installations or synced manifests using standard `skills/` paths. Mixed plugins and nonstandard layouts are skipped.

Portable Markdown supports `$ARGUMENTS`, `$0`, `$ARGUMENTS[0]`, declared argument names and `${CLAUDE_SKILL_DIR}`. Relative paths are anchored by instructions to the model. This is not a shell or the Claude runtime. Embedded shell expansion, fork isolation, agents, hooks, path gating, disallowed tools and unsupported restrictive policy block invocation. `model`, `effort` and `allowed-tools` preferences do not change Pi permissions or model settings. Legacy commands, MCP, managed enterprise policy and remote configuration are not supported.

## Troubleshooting

- **Missing `/claude-skills`:** use interactive Pi, check `pi list` or retry with `-e` and an absolute path, and check startup errors. Run `npm ci` after dependency updates.
- **Missing skill:** clear filters and check `d`, project trust, config root, sync completion and plugin enablement. Linked skill folders (symlinks and Windows junctions) are not followed, and malformed files are rejected. Fix invalid settings at the source, then `/reload`.
- **Missing autocomplete:** check Pi's skill command preference. Claude entries are not registered as native Pi skills; don't rely on the startup list or RPC `get_commands`. The agent catalog requires the `claude_skill` tool to be active.
- **Cannot invoke:** inspect the entry's user/agent decisions, override paths, conflicts and blocked reasons. The inspector can show unavailable entries without making them callable.

## Development

```sh
npm run check
npm test
npm run probe
npm run smoke
```

Tests use temporary homes and synthetic fixtures. On Windows, the file-symlink test is skipped unless the account may create symlinks. `probe` and `smoke` are POSIX-only and have not been verified with Pi 1.12. `probe` uses an installed Pi 1.10.0 release (set `PI_RELEASE` to its directory containing `node_modules`). `smoke` requires Python 3 and a POSIX pseudo-terminal. It runs the checkout's Pi CLI offline in a temporary home, installs and removes the local package, checks native skill registration and previews a synthetic skill without a model. See [architecture](memo/ARCHITECTURE.md) for verification boundaries and the [roadmap](memo/PLAN.md) for open goals.

## License

[MIT](LICENSE)
