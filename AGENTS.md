# pi-agent — agent instructions

This repo is a Pi agent that generates publishable HTML research reports.

## Runtime requirements

This agent publishes reports to an Azure Storage static website, so wherever it
runs it needs:

- **Runtime env** — the agent reads `PIWEB_ACCOUNT`, `PIWEB_CONTAINER`, and
  `PIWEB_STATIC_ENDPOINT` to locate the target storage account, container, and
  static-website endpoint.
- **Storage access** — the agent's identity needs `Storage Blob Data
  Contributor` on that account, with static-website (`$web`) enabled.
  `node scripts/grant-storage-access.mjs` grants the role, enables `$web`, and
  records `PIWEB_STATIC_ENDPOINT`.

Without these, report publishing returns 401/403 or "PIWEB_STATIC_ENDPOINT not set".

## Producing a research report

When the user asks you to analyze, research, compare, or write/produce a report
(e.g. "give me a combined analysis of…", "produce a report", "compare X and Y"), use the **research-report**
skill. Read `.agents/skills/research-report/SKILL.md` and follow it:

1. Synthesize accurate content from the conversation.
2. Author ONE self-contained, animated HTML report (inline CSS/JS + CDN GSAP).
3. Publish it: `node scripts/publish-report.mjs report.html --slug <kebab-topic>`.
4. End your reply with the printed URL on its own line: `Report link: <url>`.

Never fabricate facts or links. The published URL must come from the publish
script's output.
