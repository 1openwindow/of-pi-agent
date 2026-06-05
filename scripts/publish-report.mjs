#!/usr/bin/env node
// publish-report.mjs — upload a single HTML report to the Azure static website
// ($web) using the hosted agent's managed identity (keyless), then print the
// public URL.
//
// Runs inside the deployed hosted-agent runtime container. Zero npm dependencies:
// it mints an AAD token straight from the managed-identity endpoint that Foundry
// injects (IDENTITY_ENDPOINT/IDENTITY_HEADER, falling back to IMDS), so it does
// not need @azure/identity on its module path.
//
// Usage:
//   node scripts/publish-report.mjs <file.html> [--slug <kebab>] [--account <name>]
//                                   [--container <name>] [--endpoint <https://...>]
//
// Config (flags override env):
//   --account    PIWEB_ACCOUNT           required (your storage account name)
//   --container  PIWEB_CONTAINER         default: $web
//   --endpoint   PIWEB_STATIC_ENDPOINT   required (the storage static-website
//                                        primary endpoint, e.g.
//                                        https://<your-account>.z20.web.core.windows.net)
//   client id    AZURE_CLIENT_ID         optional (user-assigned identity)
//
// Output: progress on stderr; the final public URL is the last line on stdout.

import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";

const STORAGE_RESOURCE = "https://storage.azure.com/";
const BLOB_API_VERSION = "2021-12-02";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function fail(message) {
  process.stderr.write(`publish-report: ${message}\n`);
  process.exit(1);
}

function slugify(input) {
  return String(input)
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "report";
}

async function getManagedIdentityToken(resource, clientId) {
  const identityEndpoint = process.env.IDENTITY_ENDPOINT;
  const identityHeader = process.env.IDENTITY_HEADER || process.env.MSI_SECRET;

  // 1) App Service / Container Apps style endpoint (what Foundry typically injects).
  if (identityEndpoint && identityHeader) {
    const url = new URL(identityEndpoint);
    url.searchParams.set("resource", resource);
    url.searchParams.set("api-version", "2019-08-01");
    if (clientId) url.searchParams.set("client_id", clientId);
    const res = await fetch(url, { headers: { "X-IDENTITY-HEADER": identityHeader } });
    if (res.ok) {
      const body = await res.json();
      if (body.access_token) return body.access_token;
    } else {
      process.stderr.write(`publish-report: identity endpoint returned ${res.status}; trying IMDS\n`);
    }
  }

  // 2) IMDS fallback.
  const imds = new URL("http://169.254.169.254/metadata/identity/oauth2/token");
  imds.searchParams.set("api-version", "2018-02-01");
  imds.searchParams.set("resource", resource);
  if (clientId) imds.searchParams.set("client_id", clientId);
  const res = await fetch(imds, { headers: { Metadata: "true" } });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    fail(`could not acquire managed-identity token (IMDS HTTP ${res.status}). ${text.slice(0, 300)}`);
  }
  const body = await res.json();
  if (!body.access_token) fail("managed-identity token response had no access_token");
  return body.access_token;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = args._[0];
  if (!file) fail("missing input HTML file. Usage: publish-report.mjs <file.html> [--slug <kebab>]");

  const account = args.account || process.env.PIWEB_ACCOUNT;
  const container = args.container || process.env.PIWEB_CONTAINER || "$web";
  const endpoint = args.endpoint || process.env.PIWEB_STATIC_ENDPOINT;
  const clientId = process.env.AZURE_CLIENT_ID || undefined;

  if (!account) {
    fail(
      "PIWEB_ACCOUNT not set — pass --account <name> or set PIWEB_ACCOUNT. " +
        "On the deployed agent this is injected by scripts/grant-storage-access.mjs.",
    );
  }

  if (!endpoint) {
    fail(
      "PIWEB_STATIC_ENDPOINT not set — the static-website publish step of the deploy was not completed. " +
        "Run scripts/grant-storage-access.mjs during deployment.",
    );
  }

  const html = await readFile(file).catch((e) => fail(`cannot read ${file}: ${e.message}`));

  const slug = args.slug ? slugify(args.slug) : slugify(basename(file));
  const shortId = randomBytes(3).toString("hex");
  const prefix = `reports/${slug}-${shortId}`;
  const blobName = `${prefix}/index.html`;

  const token = await getManagedIdentityToken(STORAGE_RESOURCE, clientId);

  const containerSegment = encodeURIComponent(container); // "$web" -> "%24web"
  const blobUrl = `https://${account}.blob.core.windows.net/${containerSegment}/${blobName}`;

  process.stderr.write(`publish-report: PUT ${blobUrl} (${html.length} bytes)\n`);
  const res = await fetch(blobUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "x-ms-version": BLOB_API_VERSION,
      "x-ms-blob-type": "BlockBlob",
      "Content-Type": "text/html; charset=utf-8",
      "x-ms-blob-content-type": "text/html; charset=utf-8",
      "Content-Length": String(html.length),
    },
    body: html,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    fail(`upload failed: HTTP ${res.status} ${res.statusText}\n${text.slice(0, 600)}`);
  }

  const publicUrl = `${endpoint.replace(/\/+$/, "")}/${prefix}/`;
  process.stderr.write("publish-report: upload ok\n");
  process.stdout.write(`${publicUrl}\n`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
