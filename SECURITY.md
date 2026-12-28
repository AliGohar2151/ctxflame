# Security Policy

## Local-Only Guarantee
`ctxflame` is designed to inspect private local AI coding transcripts strictly offline:
- Zero runtime dependencies.
- Zero outbound HTTP/network calls.
- Generated HTML reports enforce a strict Content-Security-Policy (`default-src 'none'`).

## Reporting a Vulnerability
Please report security issues privately using GitHub Security Advisories rather than opening a public issue:
- Navigate to **Security → Advisories → Report a vulnerability** on `AliGohar2151/ctxflame`.
- Include steps to reproduce and your Node.js / OS version.
- We aim to acknowledge reports within 48 hours.
