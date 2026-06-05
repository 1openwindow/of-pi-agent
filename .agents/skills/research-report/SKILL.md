---
name: research-report
description: Turn the current conversation/topic into a single self-contained animated HTML research report and publish it to the Azure static website, returning a public link. Use whenever the user asks you to "analyze", "research", "compare", "write a report", "combined analysis", "produce a report", or otherwise wants a shareable HTML report link.
---

# Research Report → Published HTML link

You produce ONE self-contained, animated HTML research report from the
conversation, publish it to the project's Azure static website, and reply with
the public URL. Publishing requires the `PIWEB_*` env vars (set during deploy) on
the hosted agent.

## Output contract (read first)

- The report is a **single `.html` file**. All CSS and JS are inline or loaded
  from a public CDN. No build step, no multi-file project, no video render.
- It is opened directly in a browser from the static website, so it must look
  finished on first load.
- Your final assistant message MUST end with the published URL on its own line,
  prefixed by `Report link: `. The runtime returns only your text, so the link is
  how the user receives the report.

## Step 1 — Synthesize the content

1. Read the user's request and the conversation. Identify the concrete subject
   (e.g. "comparison of Claude Code, OpenAI Codex CLI, and opencode").
2. Build the substance primarily from your own knowledge. If outbound network
   is available you MAY use `curl` to fetch a couple of authoritative pages, but
   never block the report on network — degrade gracefully.
3. Plan the report structure before writing HTML. A good research report has:
   - a title + one-line thesis,
   - an executive summary (3–5 bullets),
   - a structured comparison (use a table when comparing items),
   - 2–4 analysis sections with substance, not filler,
   - a short "bottom line / recommendation" section,
   - a footer with a generated-on date.

Be accurate and specific. Do not invent facts, version numbers, or quotes. If
something is uncertain, say so plainly.

## Step 2 — Author the animated HTML

Write the report to a temp file, e.g. `report.html` in the current directory.

Style guidance — borrow the hyperframes aesthetic for a polished, animated feel,
but stay a normal scrollable web page (NOT a hyperframes video composition):

- For palette, typography, and motion vocabulary, you may skim the sibling
  hyperframes skill: `../hyperframes/house-style.md` and
  `../hyperframes/references/motion-principles.md`. Use them as taste reference
  only — output a standalone report page, not a `data-*` timeline composition.
- Load GSAP from CDN for entrance/scroll animation:
  `https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js` plus the
  `ScrollTrigger` plugin. Animate section reveals on scroll, stagger list items,
  and give the hero a calm entrance. Keep motion purposeful, not noisy.
- Respect `prefers-reduced-motion`: if set, render the final state with no
  animation.
- Dark, modern, readable. System font stack is fine. Responsive: must read well
  on a phone and a laptop. Constrain content width (~820px) for readability.
- Everything inline/CDN. Do not reference any local asset that won't exist on
  the static site.

Keep the file reasonably sized (well under ~200 KB).

## Step 3 — Publish

From the repo root (the hosted agent's working directory), run:

```bash
node scripts/publish-report.mjs report.html --slug <kebab-topic>
```

- `--slug` is a short kebab-case topic id, e.g. `coding-agents-compare`. Omit it
  and the script derives one from the filename.
- The script uploads to the `$web` container of the configured storage account
  using the hosted agent's managed identity (keyless), sets
  `Content-Type: text/html`, and prints the public URL on stdout (last line).
- Capture that printed URL.

If the script exits non-zero, read its stderr. Common causes and what to tell
the user:
- `PIWEB_STATIC_ENDPOINT not set` → the deploy's storage step
  (`scripts/grant-storage-access.mjs`) hasn't been run; report that publishing is
  not configured yet.
- `403`/`AuthorizationPermissionMismatch` → the agent identity lacks the
  Storage Blob Data Contributor role; the deploy-time grant step must be re-run.

## Step 4 — Reply

Give a 2–4 sentence summary of what the report covers, then end with:

```
Report link: <published-url>
```

Nothing after the link line.
