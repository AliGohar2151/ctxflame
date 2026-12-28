# AGENTS.md — ctxflame

Concise repo guide for coding agents (< 250 tokens).

## Commands
- Typecheck: `npm run typecheck`
- Build: `npm run build`
- Test: `npm test` (uses Node's built-in `node:test`)
- Full verify: `npm run verify`
- Demo run: `node dist/cli.js --demo`

## Architecture Invariants
- **Zero runtime dependencies**: keep `dependencies: {}` in `package.json`. Use Node 20+ built-ins only.
- **Exclusive waste attribution**: every detector in `src/detectors/` must register claimed tools/turns via `ClaimLedger` to avoid double-counting.
- **Offline privacy**: generated HTML reports must keep strict offline CSP and make zero network requests.
- **Tests required**: every parser bugfix or new detector must include a deterministic test in `test/`.
