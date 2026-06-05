# of-pi-agent

A Pi agent that, when deployed to **Microsoft Foundry Hosted Agents**, turns a
conversation into a single self-contained **animated HTML research report**,
publishes it to an Azure **static website** ($web) using the hosted agent's
**managed identity (keyless)**, and replies with the public link.

## What's in this repo

Agent-owned assets (read at runtime from `/workspace`):

- `.agents/skills/research-report/` — author an animated, single-file HTML report
  and publish it; the reply ends with `Report link: <url>`.
- `.agents/skills/hyperframes/`, `.agents/skills/hyperframes-cli/` — installed via
  `npx skills add` for report animation aesthetics (taste reference; no video
  render in the slim runtime).
- `scripts/publish-report.mjs` — keyless upload of an HTML file to `$web`, prints
  the public URL.
- `scripts/grant-storage-access.mjs` — deploy-time: grant the agent identity
  `Storage Blob Data Contributor`, enable `$web`, and record `PIWEB_*` env
  (you supply your own account / resource group / subscription).
- `AGENTS.md` — loaded by pi in both the deploy session and the hosted agent;
  steers deploy + report-generation behavior.
- `prompts/research-report.md` — the demo prompt.

Skills were added with:

```bash
npx skills add https://github.com/heygen-com/hyperframes --skill hyperframes --copy -y
npx skills add https://github.com/heygen-com/hyperframes --skill hyperframes-cli --copy -y
```

## Demo (two phases)

**Phase A — deploy (local pi session):**

Install the open-foundry skill, then deploy:

```bash
npx skills add 1openwindow/open-foundry
```

In a pi session in this repo, say:

> Deploy this pi agent to foundry.

The deploy uses the open-foundry skill, plus satisfies the two runtime
requirements from `AGENTS.md`: add the three `PIWEB_*` env entries to the
generated agent files, and after the first deploy run `grant-storage-access.mjs` (supply your storage
account via `--account` / `PIWEB_ACCOUNT`, resource group via
`--resource-group` / `PIWEB_RESOURCE_GROUP`, subscription via the azd
`AZURE_SUBSCRIPTION_ID`) before deploying again.

**Phase B — use it (talk to the hosted agent):**

Send the deployed agent one message, e.g.:

> Give me a combined analysis of three coding agents: Claude Code, OpenAI Codex CLI, and opencode.

It generates the report, publishes it, and replies with a link like:

```
Report link: https://<your-account>.<zone>.web.core.windows.net/reports/coding-agents-compare-ab12cd/
```

## Testing repeatedly (keep the sample fresh)

This sample is **fresh BYO**. The files open-foundry generates on deploy
(`Dockerfile`, `.dockerignore`, `azure.yaml`, `agent.yaml`, `agent.manifest.yaml`),
plus `.azure/` and a temporary `report.html`, are **git-ignored** — so deploying
never dirties the tracked sample and you cannot accidentally commit them.

Reset back to the pristine sample after a test run:

```bash
git clean -fdX             # remove all ignored files (including .azure/)
git clean -fdX -e .azure   # ...but keep your azd env for a faster re-deploy
```

Afterwards `git status` should report nothing to commit.

## Publishing configuration

The hosted agent reads these env vars (set during Phase A by
`grant-storage-access.mjs`, injected via `agent.yaml` / `agent.manifest.yaml`):

| Variable | Default | Purpose |
|---|---|---|
| `PIWEB_ACCOUNT` | _your storage account_ | storage account name |
| `PIWEB_CONTAINER` | `$web` | static website container |
| `PIWEB_STATIC_ENDPOINT` | _resolved_ | static website primary endpoint |
| `AZURE_CLIENT_ID` | _optional_ | only for a user-assigned identity |

### Prerequisites / notes

- The identity running Phase A (`azd auth`) needs **Owner** or **User Access
  Administrator** on your storage account to create the role assignment.
- The hosted agent sandbox must allow outbound HTTPS to
  `*.blob.core.windows.net`.
- Static website hosting is enabled best-effort by `grant-storage-access.mjs`;
  if that step can't, enable `$web` (index document `index.html`) once on the
  account.
- Publishing only works on the **deployed** agent (managed identity). Running the
  publish step in a local pi session is not supported.
