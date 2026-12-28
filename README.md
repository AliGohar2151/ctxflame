<p align="center">
  <img src="assets/banner.svg" alt="ctxflame — Context Window Flamegraphs &amp; Snowball Tax Profiler for AI Coding Agents" width="100%" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ctxflame"><img src="https://img.shields.io/npm/v/ctxflame?style=flat-square&amp;color=f97316" alt="npm version" /></a>
  <a href="https://github.com/AliGohar2151/ctxflame/actions/workflows/ci.yml"><img src="https://github.com/AliGohar2151/ctxflame/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <img src="https://img.shields.io/badge/dependencies-0-22c55e?style=flat-square" alt="Zero Runtime Dependencies" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-38bdf8?style=flat-square" alt="Node 20+" />
  <img src="https://img.shields.io/badge/license-MIT-f97316?style=flat-square" alt="MIT License" />
  <img src="https://img.shields.io/badge/privacy-100%25%20offline-a78bfa?style=flat-square" alt="100% Offline" />
</p>

<p align="center">
  <strong>Chrome DevTools Flamegraphs for your AI coding agent's context window.</strong><br />
  See <em>why</em> Claude Code, Codex CLI, and Gemini CLI burn tokens, pinpoint your <strong>Snowball Tax</strong>, and stop context leaks in 3 seconds — zero API keys, zero telemetry, zero runtime dependencies.
</p>

---

## Try it in 3 seconds (Node.js 20+)

```bash
# Run on the built-in multi-agent demo dataset (no local logs required)
npx ctxflame --demo

# Generate an interactive offline HTML Context Flamegraph
npx ctxflame flame --demo --open

# Scan your real local Claude Code, Codex CLI, and Gemini CLI logs
npx ctxflame
```

Or install globally:

```bash
npm install -g ctxflame
ctxflame --demo
```

<p align="center">
  <img src="assets/flamegraph-preview.png" alt="ctxflame Interactive Context Window Flamegraph Dashboard" width="100%" />
</p>

---

## Why `ctxflame`? (The Snowball Tax Problem)

Usage counters tell you **how much** you spent. **`ctxflame` shows you _why_ and _which exact turn_ blew up your bill.**

When an AI coding agent reads a 41k-token `package-lock.json` on Turn #3 and continues for 13 more turns, you don't pay for 41k tokens once — you pay for it **14 times** (`552k` cumulative re-billed tokens). That quadratic carry-over is the **Snowball Tax**.

| Capability | Plain Token Counters | `ctxflame` |
| :--- | :---: | :---: |
| Multi-agent local log parsing (Claude Code, Codex CLI, Gemini CLI) | ✅ | ✅ |
| Deduplicates Claude Code multi-block JSONL usage (`message.id`) | ⚠️ Varies | ✅ |
| **Interactive Turn-by-Turn Context Flamegraph (offline HTML)** | ❌ | ✅ |
| **Snowball Tax Multiplier (`×N turns`) per tool output** | ❌ | ✅ |
| **6 Deterministic Waste Detectors with non-overlapping attribution** | ❌ | ✅ |
| **Shareable Dark-Mode SVG Context Health Card** | ❌ | ✅ |
| **CI Budget Gate (`ctxflame check`) for `CLAUDE.md` / `AGENTS.md`** | ❌ | ✅ |
| **Zero runtime dependencies (`dependencies: {}`)** | ❌ | ✅ |

---

## Shareable Context Health Card

Generate a crisp dark-mode SVG card for your team docs, PRs, or social posts (`npx ctxflame card --demo`):

<p align="center">
  <img src="assets/demo-card.svg" alt="ctxflame Shareable Context Health Card" width="760" />
</p>

---

## 6 Deterministic Offline Waste Detectors

`ctxflame` never sends your code or prompts to an LLM. All 6 detectors run locally in `<20ms` using an exclusive **Claim Ledger** so the same tokens are never double-counted (and total waste is capped conservatively at 85% of session spend):

| Detector | What It Catches | Example Fix |
| :--- | :--- | :--- |
| **`snowball-bloat`** | Tool/file outputs `>= 6k` tokens re-billed across subsequent turns | Add `package-lock.json` / `dist/` to `.claudeignore`; pipe verbose tests via `tail -n 80` |
| **`cache-thrash`** | Mid-session cold cache rewrites (>5m idle TTL expiry or prefix mutations) | Run `/compact` after stepping away >5m; avoid editing `CLAUDE.md` mid-thread |
| **`doom-loop`** | 3+ consecutive failing retries of the same command/tool target | Interrupt after 2 identical failures and inspect root cause directly |
| **`redundant-read`** | Same file read 3+ times in a session with zero intervening edits | Pin key interfaces/invariants in `AGENTS.md` / `CLAUDE.md` |
| **`overkill-model`** | Flagship reasoning models (Opus, o3, GPT-5 Pro) on trivial 0-tool Q&A | Route quick questions/formatting to Haiku, Flash, or `o4-mini` |
| **`context-rot`** | Uncompacted turns running above 65% context window saturation | Trigger `/compact` or handoff summary before 60% context saturation |

Run `npx ctxflame detectors` to inspect every detector's exact formula.

---

## Commands & Flags

```bash
# Default terminal report across all discovered local logs
npx ctxflame [--agent all|claude-code|codex|gemini-cli] [--since 7d] [--project my-app]

# Generate interactive offline HTML Context Flamegraph
npx ctxflame flame [--demo] [--out ctxflame-report.html] [--open]

# Generate shareable dark-mode SVG Health Card
npx ctxflame card [--demo] [--out ctxflame-card.svg]

# Print actionable optimization playbook (--apply updates .claudeignore)
npx ctxflame fix [--demo] [--apply]

# Audit repo instruction files (CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules) in CI
npx ctxflame check . --max-tokens 4000 [--github-summary]

# Export structured JSON (schemaVersion: 1) or GitHub-Flavored Markdown
npx ctxflame --demo --json
npx ctxflame --demo --md

# Analyze a single trace file (Claude, Codex, Gemini, or generic JSONL)
npx ctxflame --input ./trace.jsonl
```

### Custom Model Pricing Overrides

Cost figures are transparent estimates based on public API list prices (USD / 1M tokens) to rank waste — not invoices. Override any model family with `CTXFLAME_PRICES`:

```bash
CTXFLAME_PRICES=./my-prices.json npx ctxflame
```

---

## GitHub Actions CI: Prevent Instruction File Bloat

Every line added to `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, or `.github/copilot-instructions.md` is paid on **every single turn by every developer on your team**. Gate pull requests automatically:

```yaml
name: Agent Context Budget
on: [pull_request]

jobs:
  ctxflame-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx --yes ctxflame check . --max-tokens 4000 --github-summary
```

---

## Supported Local Log Sources

| Agent | Default Local Path | Parser Details |
| :--- | :--- | :--- |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | Deduplicates repeated content-block usage by `message.id`/`requestId`, links `tool_use` ↔ `tool_result`, detects `compact_boundary` & `isSidechain` |
| **OpenAI Codex CLI** | `~/.codex/sessions/**/rollout-*.jsonl` | Parses `token_count` events (per-turn & cumulative diffs), drops duplicates, splits `cached_input_tokens`, flushes trailing tool calls, detects shell file reads |
| **Gemini CLI** | `~/.gemini/tmp/*/chats/*.{json,jsonl}` | Reads both JSON and JSONL snapshots, splits cached tokens, counts `thoughts` as output, parses inline `toolCalls[]` |
| **Generic JSONL** | `--input trace.jsonl` | Clean schema (`model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `tools[]`) for custom in-house agents |

---

## Privacy & Security

- **100% local & offline:** `ctxflame` makes **zero network requests** and collects **zero telemetry**.
- **Strict Content-Security-Policy:** Generated HTML flamegraph reports ship with `default-src 'none'` (inline styles/script only) so you can safely archive or share reports offline.
- **Zero runtime dependencies & npm provenance:** `package.json` has `"dependencies": {}` and releases publish from GitHub Actions with signed Sigstore provenance.

---

## Architecture

```mermaid
flowchart LR
  A["Local Transcripts\n(Claude / Codex / Gemini / JSONL)"] --> B["Parsers & Deduplicator"]
  B --> C["Normalized Session IR"]
  C --> D["6 Waste Detectors\n(Exclusive Claim Ledger)"]
  D --> E["Health Scorer & Flame Frames"]
  E --> F["Terminal ANSI"]
  E --> G["Interactive HTML Flamegraph"]
  E --> H["SVG Health Card / JSON / MD"]
```

---

## Roadmap

- [x] Multi-agent parsers (Claude Code, Codex CLI, Gemini CLI, Generic JSONL)
- [x] Interactive offline Context Flamegraph + Turn Snowball Inspector
- [x] 6 deterministic waste detectors + shareable SVG Health Card
- [x] CI repository instruction budget checker (`ctxflame check`)
- [x] Published to npm registry with signed provenance (`npx ctxflame`)
- [ ] OpenCode & Cursor transcript parsers
- [ ] Before/after optimization bookmarking (`ctxflame mark`) & weekly savings trendline
- [ ] Claude Code live status-line integration (`ctxflame statusline`)

---

## Contributing & Releasing

Contributions are warmly welcome! Adding a new waste detector is a single file in `src/detectors/` plus a unit test in `test/`. See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup and release instructions.

## License

[MIT](LICENSE) © 2026 AliGohar2151
