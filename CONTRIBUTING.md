# Contributing to `ctxflame`

Thank you for contributing to `ctxflame`! We welcome new waste detectors, agent transcript parsers, pricing updates, and flamegraph UX improvements.

## Core Principles
1. **Zero runtime dependencies** — `dependencies` in `package.json` must remain `{}`.
2. **100% local & offline** — Never send user transcripts, prompts, or telemetry over the network.
3. **Deterministic & tested** — Every parser or detector change requires a unit test using `node:test`.

## Local Setup
```bash
git clone https://github.com/AliGohar2151/ctxflame.git
cd ctxflame
npm install
npm run clean
npm run verify
npm run demo
```

## Adding a New Waste Detector (3 Steps)
1. Create `src/detectors/<yourDetector>.ts` implementing `WasteDetector`.
2. Claim any explained tool IDs or turn indices in `ClaimLedger` so waste is never double-counted.
3. Register it in `src/detectors/index.ts` and add a test in `test/detectors.test.ts`.

## Publishing Releases to npm

`.github/workflows/release.yml` automatically publishes to npm with provenance (`npm publish --provenance --access public`) on any `v*` tag push when `NPM_TOKEN` is configured:

1. Create an **Automation** (granular) npm access token with publish permission on [npmjs.com](https://www.npmjs.com/).
2. Add it to GitHub under **Settings → Secrets and variables → Actions → New repository secret** as `NPM_TOKEN`.
3. Bump `version` in `package.json`, commit, and push a matching tag:
   ```bash
   git tag v0.1.1 && git push origin v0.1.1
   ```

Or publish manually from your local machine:
```bash
npm login
npm run clean && npm run verify
npm publish --access public
```
