# Claude Fork implementation plan

Status: Phases 0–5 complete for local use. Not published. Package: `claude_fork`. Target the installed Pi 1.10.0 and Claude Code 2.1.322 layouts first. Use synthetic fixtures, not copies of real user data.

## 0. Prove the integration boundary

- Verify Pi lifecycle, trust, native skill ordering, command completion, typed invocation, agent listing, and reload behavior using a minimal isolated extension after approval.
- Exercise each row of the `design.md` visibility table, including manually typed hidden names. Test `/skill:claude:review` with a native `review`, arguments, and an already occupied fallback. Verify the independent registry, interactive completion and `claude_skill` tool. Check that name-only entries expose no descriptions or paths, including through the tool schema.
- Pin down Claude settings precedence (especially user-local vs shared project), frontmatter combinations, rule matching and synced account selection. Record evidence separately from proposed defaults.
- **Gate:** if exact visibility or native interaction cannot be achieved with public APIs, show the failing case and agree on a fallback before building the rest. No Pi patches.

### Phase 0 results

`sh test/phase0.sh` passed with Pi 1.10.0 and Node 26.2.0 for trusted and untrusted projects. The probe uses temporary homes, synthetic native files, an inline registry, Pi's completion provider and a simulated model. It verifies the five visibility states, tool schema, actual provider-bound prompt, typed input, argument forwarding, native precedence, occupied fallback and trust across reload. Inspect the provider request, not `session.systemPrompt` after a turn: the latter reverts to the base prompt. This is not a live terminal test or a test of real Claude discovery.

- **Decision: follow Claude exactly.** [Claude's permissions documentation](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust) says `~/.claude/settings.local.json` applies only when starting in the home directory itself. Never apply home-local overrides globally.
- [Settings](https://code.claude.com/docs/en/settings#settings-precedence): project local outranks shared project, then user. Permission rules combine; evaluate deny, ask, then allow. [Skill rules](https://code.claude.com/docs/en/skills) distinguish exact names from argument patterns and treat deny aliases more broadly than allow aliases. Verify direct user invocation, per-key override merging and frontmatter conflicts with synthetic cases before claiming parity. Never widen restrictions on uncertainty.
- [Sync settings](https://code.claude.com/docs/en/settings-reference#syncclaudeaiskills): honor applicable `syncClaudeAiSkills: false` and `syncClaudeAiPlugins: false` even for cached resources. Non-credential active account selection and completion markers remain unverified; skip ambiguous caches.

## 1. Package and discovery

- Scaffold the TypeScript Pi package and test runner. Separate filesystem readers from pure resolution. Use minimal dependencies.
- Discover personal and trusted ancestor skills, completed synced manifests, and active skill-only installations. Handle custom config roots, worktrees, missing roots, malformed files, duplicates, symlinks and stale versions. Never scan every plugin cache version as installed.
- **Pass:** fixtures cover each source, disabled and mixed plugins, project boundaries, multiple accounts and untrusted projects. No Claude installation yields an empty registry, not an error.

**Phase 1 implementation notes:** `src/discovery.ts` returns candidates only. A nonempty `.last-complete-round` plus a valid manifest is the current completion heuristic, not a documented protocol. A single cached account is used when no verified selector is supplied; multiple accounts require explicit selection. Plugin support is limited to explicitly enabled v2 cache installations or synced manifests using standard `skills/` paths. Symlinked entries and nonstandard plugin paths are skipped. Discovery does not grant invocation rights; the adapter must use the policy registry.

## 2. Policy and naming

- Build a registry with source identity, scope, canonical name, invocation name, permissions, effective visibility, explanations and compatibility diagnostics.
- Test overrides, frontmatter, `Skill` allow/ask/deny rules, plugin enablement, qualified names, native collisions and aliases. Do not apply Claude rules to independent Pi skills.
- **Pass:** table-driven tests verify both positive and negative access for user and agent, including aliases. Invalid policy cannot silently enable restricted skills.

**Phase 2 implementation notes:** `buildRegistry()` reserves real names before fallbacks and keeps conflicts inspectable. `resolve(name, actor)` returns `unowned` for native/unknown commands and `deny`, `ask`, or `allow` for Claude routes. Only `allow` may run without confirmation. Conservative choices pending independent Claude parity verification: apply Skill restrictions to both actors, intersect frontmatter restrictions with per-key overrides, treat exact-name restrictions as applying regardless of arguments, and block unsupported restrictive patterns. Namespace wildcards match complete namespace segments. Fork, agent, hooks, path gating, disallowed tools and embedded shell expansions are blocked rather than emulated.

## 3. Pi integration and portable execution

- Implement the verified adapter from phase 0. Test short and qualified synced commands against identical policies, including alias conflicts. Refresh registry snapshots at startup and reload, clear stale project state, and respect Pi command discovery preferences.
- Resolve instructions from original files, preserving relative paths. Test positional and whole arguments, directory placeholders, missing files and unsupported syntax. No discovery-time script execution.
- **Pass:** integration tests verify listing, invocation and prompt contents independently, including name-only description omission, manual off/agent-only rejection, and native Pi behavior unchanged.

**Phase 3 implementation notes:** Pi loads `src/index.ts` via the package manifest. `test/extension.test.mjs` runs actual package loading and request handling in temporary homes with a simulated provider, including late native resources, live command preferences, confirmation, untrusted headless operation, and reload. This is not a live terminal test. TypeScript checks project code with `skipLibCheck` because Pi 1.10.0's model declarations import JSON without NodeNext attributes. Body-only edits are read at invocation; changed metadata, missing files, symlink substitutions, and dynamic shell syntax require a reload or correction.

## 4. Read-only inspector

- Implement `/cf-skills` search, filters, detail, provenance, compatibility, preview and invocation with arguments. Route commands and UI through the same eligibility checks.
- **Pass:** keyboard navigation, narrow screens, empty states, stale files, cancellation, blocked entries and invocation tested. No edit actions.

**Phase 4 implementation notes:** `/cf-skills` is interactive only. Use `/` to search (submit an empty query to clear), `s` and `v` to cycle source and visibility, `d` for diagnostics, arrows or Page Up/Down to move, Enter for details, and Esc to go back. In details, `p` previews the original file as terminal-safe text and `r` prompts for arguments only for eligible user routes. The command rechecks session identity and uses the same invocation function as typed commands. SDK tests drive the real component with simulated terminal input; live terminal verification remains in Phase 5.

## 5. Release verification

- Run tests in isolated homes and trusted/untrusted repositories. Compare directory contents before and after inspection, invocation preparation and reload. Ensure no Claude file writes, Pi skill copies, network sync, or unexpected child processes by the extension.
- Document installation, supported versions, reload, conflict rules, unsupported features and troubleshooting. Perform an opt-in local smoke test without invoking real skill scripts.
- **Pass:** clean install and uninstall leave native skills intact. Publish only after separate approval.

**Phase 5 results:** On Linux, Node 26.2.0 and Pi 1.10.0, clean offline `npm ci`, `npm run check`, 45 tests, `npm run probe`, `npm run smoke` and `npm pack --dry-run` passed. `test/side-effects.test.mjs` compares temporary home trees and guards child-process, fetch and socket APIs during direct extension calls. `test/smoke.py` runs the real CLI in an isolated pseudo-terminal, verifies native skill registration before and after package removal, and opens a synthetic skill preview with no model. No real Claude skills were invoked. This does not establish compatibility with other Pi versions or undocumented Claude cache layouts. See [README.md](../README.md) for local setup and limitations.
