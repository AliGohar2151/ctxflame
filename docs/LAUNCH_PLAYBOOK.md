# `ctxflame` — Open-Source Launch Playbook (Path to 1,000+ Stars)

Building a great tool is half the battle; getting developers to discover and try it in 3 seconds is the other half. Use this checklist when you publish `v0.1.0`.

---

## Pre-Launch Checklist
- [ ] Publish `ctxflame@0.1.0` to npm (`npm publish`) so `npx ctxflame --demo` works globally without cloning.
- [ ] Verify GitHub repository **About** section:
  - Description: `Context window flamegraphs & Snowball Tax profiler for AI coding agents (Claude Code, Codex CLI, Gemini CLI). 0 runtime deps, 100% offline.`
  - Topics: `ai-agents`, `claude-code`, `codex`, `gemini-cli`, `flamegraph`, `developer-tools`, `cli`, `typescript`, `llm-cost`
- [ ] Pin `ctxflame` on your GitHub profile and set a social preview image (use `assets/flamegraph-preview.png`).
- [ ] Open 3–4 approachable `good first issue` tickets (e.g., *"Add OpenCode SQLite transcript parser"*, *"Add Cursor composer log parser"*, *"Add `ctxflame mark` before/after savings tracker"*).

---

## Launch Day Sequence (Tuesday–Thursday, 8:00–10:00 AM PT)

### 1. Show HN (Highest Conversion for Developer CLIs)
- **Title:** `Show HN: Ctxflame – Context window flamegraphs and Snowball Tax profiler for coding agents`
- **Link:** `https://github.com/AliGohar2151/ctxflame`
- **First Comment (keep honest, technical, zero hype):**
  > Hi HN — I built `ctxflame` because token usage counters told me *how much* Claude Code and Codex were spending, but not *why*.
  >
  > The biggest cost surprise I found in my own transcripts was what I'm calling the **Snowball Tax**: if an agent reads a 40k-token `package-lock.json` on turn 3 and runs 14 more turns, you pay for that file 14 times. Same for verbose `npm test` dumps or an 8-minute coffee break invalidating Anthropic's 5-minute prompt cache.
  >
  > `ctxflame` parses local Claude Code, Codex CLI, and Gemini CLI logs completely offline (zero runtime deps, no LLM calls, no telemetry) and generates a turn-by-turn **Context Flamegraph** HTML report + 6 deterministic waste detectors + a CI gate (`ctxflame check`) for `CLAUDE.md`/`AGENTS.md` bloat.
  >
  > You can try it on the built-in multi-agent sample dataset in 3 seconds:
  > `npx ctxflame --demo` or `npx ctxflame flame --demo --open`
  >
  > Would love feedback on the Snowball Tax attribution math and which agent log formats to support next!

### 2. Reddit Communities (Tailor Angle to Each Subreddit)
- **`r/ClaudeAI` / `r/ClaudeCode`**: Lead with a real screenshot of `assets/flamegraph-preview.png` showing how a single `package-lock.json` read (`×14`) + an 8-minute idle cache miss accounted for 64% of session spend.
- **`r/codex` & `r/LocalLLaMA`**: Highlight multi-agent support, zero dependencies, and 100% offline CSP HTML report.
- **`r/devtools` / `r/typescript`**: Share the architecture story of building a zero-dependency TypeScript CLI + interactive SVG flamegraph using only Node 20+ built-ins.

### 3. X / Twitter & LinkedIn Visual Thread
1. **Tweet 1 (Visual Hook):** Attach `assets/flamegraph-preview.png`. *"I built Chrome DevTools Flamegraphs for AI coding agents. Turns out a single `package-lock.json` read on Turn 3 gets re-billed 14× (the Snowball Tax). Zero deps, 100% offline. Try it in 3 seconds: `npx ctxflame --demo`"*
2. **Tweet 2:** Attach `assets/demo-card.svg` showing the shareable Context Health Card (`npx ctxflame card`).
3. **Tweet 3:** Show the GitHub Actions CI gate (`ctxflame check . --max-tokens 4000`) that catches `CLAUDE.md` / `AGENTS.md` bloat before PRs merge.

### 4. Awesome Lists & Weekly Newsletters (Compounding Evergreen Stars)
Submit clean PRs (following each repo's contribution guidelines) to:
- `awesome-claude-code` / `awesome-ai-agents` / `awesome-cli-apps`
- Submit to **Node Weekly**, **TLDR Dev**, **Console.dev**, and **Hacker Newsletter**.

---

## Weeks 2–4: Sustain Momentum
- Ship **v0.2.0** (Cursor / OpenCode parsers) and post a short changelog demo video/GIF.
- Respond rapidly to every issue and PR; tag contributors in release notes.
- Encourage users to share their `ctxflame card` SVG grades online!
