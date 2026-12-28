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
npm run verify
npm run demo
```

## Adding a New Waste Detector (3 Steps)
1. Create `src/detectors/<yourDetector>.ts` implementing `WasteDetector`.
2. Claim any explained tool IDs or turn indices in `ClaimLedger` so waste is never double-counted.
3. Register it in `src/detectors/index.ts` and add a test in `test/detectors.test.ts`.
