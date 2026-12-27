# Claude Compat

`pi-claude-compat` is a TypeScript extension for Pi, not a fork of Pi or Claude Code. It lets users and agents invoke Claude-managed skills in place while keeping native Pi skills independent.

## Start here

- `memo/design.md` defines v1 behavior, visibility rules, and exclusions.
- `memo/ARCHITECTURE.md` explains the independent registry and Pi integration boundaries.
- `memo/PLAN.md` tracks proposed work and acceptance criteria. Remove completed items and record durable decisions in the design or architecture. See `README.md` for usage and `npm run smoke` for the isolated POSIX CLI install/preview/remove test. If public Pi APIs cannot preserve the agreed behavior, document the failing case and ask before changing the design.

Use Node 22.19+ and `npm ci`. Run `npm run check` for strict project TypeScript checking and `npm test` for synthetic unit tests plus a package-level Pi SDK session with a simulated provider. `npm run probe` runs the separate offline Pi SDK feasibility probe. It defaults to `~/.pi/agent/install/releases/1.10.0`; set `PI_RELEASE` to another release directory containing `node_modules` if needed. `src/index.ts` is the Pi entry point. For an opt-in interactive test, run `pi -e .` from this checkout after installing dependencies. Do not invoke real skill scripts in automated tests.

`src/discovery.ts` returns candidates and settings evidence, not invocation decisions. Inject the home directory, optional `CLAUDE_CONFIG_DIR`, and trust decision from the adapter. Never apply home-local settings to other projects. Use `buildRegistry()` from `src/registry.ts` for routing and access checks: `unowned` passes through, `deny` stops, `ask` requires explicit confirmation, and `allow` permits loading. Expose only `agentListing` to the model, never full entries.

## Implementation rules

- Keep Claude files and settings read-only. Never copy, migrate, or symlink skills into Pi. Do not patch Pi core or use private Pi imports.
- Check Pi project trust **before** reading project settings or skills. Use only local, completed sync manifests. Never merge accounts or inspect credentials. Include only enabled skill-only plugins.
- Keep discovery, policy resolution, and Pi integration separate. Rebuild the in-memory registry on startup and `/reload`; discard stale project state on session changes.
- Native Pi skills win name conflicts. Offer `/claude:<name>` for a conflicting Claude skill when available. Resolve aliases to canonical identities before checking policy.
- Route `/<name>`, `/skill:<name>`, `/claude-skills` invocation, and the `claude_skill` agent tool through shared policy checks. Distinguish user and agent access. Hiding a completion is not sufficient: check typed commands too. Never expose descriptions or paths for name-only entries in the agent listing.
- Load instructions on demand from the original skill directory. Never execute embedded shell expansions or grant permissions from skill metadata. Explain blocked skills in the read-only inspector.

## Verification

Use synthetic fixtures in temporary homes and repositories, not real user configurations or synced content. Test listing and invocation separately for every visibility state, including aliases, collisions, untrusted projects, and reloads. Verify that Claude files remain unchanged and native Pi skills still work. Keep the specifications in sync with approved behavior changes.
