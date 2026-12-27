# Claude Compat roadmap

Proposed work after `0.1.0`, in priority order. The [design](design.md) defines current behavior; the [architecture](ARCHITECTURE.md) records implementation decisions. Keep this file for open goals only.

## 1. Verify Claude permission behavior

Compare Claude Compat against a pinned Claude Code version using synthetic skills and settings. Focus on cases where a stricter interpretation could block a legitimate invocation:

- Exact `Skill(name)` versus `Skill(name *)` with and without arguments.
- Direct user invocation versus agent invocation across short names, qualified names and Pi fallbacks.
- Conflicts between frontmatter, per-key overrides and permission rules across scopes.

**Done when:** each case has a regression test and a documented expected result or explicit compatibility limitation. Keep ambiguous restrictions blocked; review any proposed widening of access before implementing it.

## 2. Make synced cache selection more reliable

Investigate whether local, non-credential metadata can identify the active account and tie a manifest to a completed sync round. Cover interrupted updates, stale account directories and mismatched skill/plugin generations.

**Done when:** fixtures show that only one verified account and completed generation are used, or `/claude-skills` explains why selection is unsafe. If no reliable signal exists, document the limitation rather than guessing, merging accounts or reading credentials.

## 3. Expand compatibility testing

Automate checks on the minimum supported Node version and a current Node release. `npm run check` and `npm test` pass with Pi 1.12.0 on Windows; `probe` and `smoke` are POSIX-only and have not been run with it. Run them with Pi 1.12.0, and test each newer Pi release before claiming support. Include reload, native collisions, trust changes, terminal preview and uninstall.

**Done when:** the [README](../README.md) lists reproducible results by platform and version, including any skipped checks. Use isolated homes and synthetic fixtures only.

## Requires a separate decision

- **Project-local visibility editing:** if approved, design a separate writer limited to the trusted project's `.claude/settings.local.json`. Specify change previews, preservation of unrelated keys, concurrent-edit handling and recovery before implementation. The current extension stays read-only.
- **npm publication:** Pi installs the package from GitHub. Keep `private: true` in `package.json` until an npm release is explicitly approved.
