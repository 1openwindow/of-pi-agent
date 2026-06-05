#!/usr/bin/env node
// grant-storage-access.mjs — deploy-time setup so the hosted agent can publish
// HTML reports to the Azure static website ($web) keyless.
//
// It does three things (all idempotent, reusing `azd auth token` — no `az` CLI):
//   1. Grants the hosted agent's Instance Identity the role
//      `Storage Blob Data Contributor` on the storage account.
//   2. Best-effort enables static website hosting ($web, index=index.html).
//   3. Reads the account's static-website endpoint and stores PIWEB_* in the
//      azd environment so `azd deploy` injects them into the container.
//
// Run AFTER the first `azd deploy` (the agent identity must exist), then run
// `azd deploy` again to apply the PIWEB_* env vars.
//
// Usage:
//   node scripts/grant-storage-access.mjs \
//     [--account <name>] [--subscription <sub>] [--resource-group <rg>] \
//     [--scope <storage-arm-id>] [--agent <name>] [--principal-id <guid>] \
//     [--no-enable-static-website] [--dry-run]
//
// Account ARM scope resolution order:
//   --scope  >  PIWEB_ACCOUNT_RESOURCE_ID  >  built from
//   (--subscription | azd AZURE_SUBSCRIPTION_ID) +
//   (--resource-group | PIWEB_RESOURCE_GROUP) +
//   (--account | PIWEB_ACCOUNT).
// No values are baked in — supply your own account / resource group / subscription.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const STORAGE_BLOB_DATA_CONTRIBUTOR = "ba92f5b4-2d11-453d-a403-e96b0029c9fe";

function parseArgs(argv) {
  const flags = new Set(["dry-run", "no-enable-static-website", "help"]);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (flags.has(key)) {
        out[key] = true;
      } else {
        out[key] = argv[++i];
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function run(cmd, cmdArgs, { allowFail = false } = {}) {
  const res = spawnSync(cmd, cmdArgs, { encoding: "utf8" });
  if (res.status !== 0) {
    if (allowFail) return undefined;
    const stderr = (res.stderr || "").trim();
    throw new Error(`command failed: ${cmd} ${cmdArgs.join(" ")}\n${stderr}`);
  }
  return (res.stdout || "").trim();
}

function azdEnvValues() {
  const out = run("azd", ["env", "get-values", "--output", "json"], { allowFail: true });
  if (!out) return {};
  try {
    return JSON.parse(out);
  } catch {
    return {};
  }
}

function azdToken(scope) {
  const out = run("azd", ["auth", "token", "--scope", scope, "--output", "json"]);
  const token = JSON.parse(out).token;
  if (!token) throw new Error(`azd auth token returned no token for scope ${scope}`);
  return token;
}

function azdEnvSet(name, value) {
  run("azd", ["env", "set", name, value]);
}

function readAgentNameFromYaml() {
  try {
    return readFileSync("agent.yaml", "utf8").match(/^\s*name:\s*["']?([^"'\s]+)["']?\s*$/m)?.[1];
  } catch {
    return undefined;
  }
}

function resolvePrincipalId(agentName) {
  if (!agentName) return undefined;
  const out = run("azd", ["ai", "agent", "show", agentName, "--no-prompt"], { allowFail: true });
  if (!out) return undefined;
  return out.match(/Instance Identity Principal ID\s+([0-9a-fA-F-]{36})/)?.[1];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stderr.write("See header of scripts/grant-storage-access.mjs for usage.\n");
    return;
  }
  const env = azdEnvValues();

  const account = args.account || process.env.PIWEB_ACCOUNT || env.PIWEB_ACCOUNT;
  if (!account) {
    throw new Error("storage account not set; pass --account <name> or set PIWEB_ACCOUNT.");
  }

  let scope = args.scope || process.env.PIWEB_ACCOUNT_RESOURCE_ID || env.PIWEB_ACCOUNT_RESOURCE_ID;
  if (!scope) {
    const subscription =
      args.subscription || env.AZURE_SUBSCRIPTION_ID || process.env.AZURE_SUBSCRIPTION_ID;
    const resourceGroup =
      args["resource-group"] || process.env.PIWEB_RESOURCE_GROUP || env.PIWEB_RESOURCE_GROUP;
    if (!subscription) {
      throw new Error("subscription not set; pass --subscription <id> or set AZURE_SUBSCRIPTION_ID (azd env).");
    }
    if (!resourceGroup) {
      throw new Error("resource group not set; pass --resource-group <name> or set PIWEB_RESOURCE_GROUP.");
    }
    scope = `/subscriptions/${subscription}/resourceGroups/${resourceGroup}/providers/Microsoft.Storage/storageAccounts/${account}`;
  }
  const subscription = scope.match(/\/subscriptions\/([^/]+)/)?.[1];
  if (!subscription) throw new Error(`scope is not a valid ARM resource id: ${scope}`);

  const agent = args.agent || readAgentNameFromYaml();
  const principalId = args["principal-id"] || resolvePrincipalId(agent);
  if (!principalId) {
    throw new Error("Instance Identity Principal ID not found; deploy the agent first (`azd deploy`), or pass --principal-id.");
  }

  process.stderr.write(`account:   ${account}\n`);
  process.stderr.write(`scope:     ${scope}\n`);
  process.stderr.write(`agent:     ${agent ?? "(unknown)"}\n`);
  process.stderr.write(`principal: ${principalId}\n`);

  if (args["dry-run"]) {
    process.stderr.write("dry-run: no changes made\n");
    return;
  }

  // 1) Role assignment (control plane, ARM REST).
  await grantRole(scope, subscription, principalId);

  // 2) Best-effort enable static website (data plane).
  if (!args["no-enable-static-website"]) {
    await enableStaticWebsite(account);
  }

  // 3) Resolve the static-website endpoint and persist PIWEB_* env.
  const webEndpoint = await readWebEndpoint(scope);
  if (!webEndpoint) {
    throw new Error(
      "storage account has no static-website endpoint (primaryEndpoints.web). " +
        "Enable static website on the account, then re-run.",
    );
  }
  azdEnvSet("PIWEB_ACCOUNT", account);
  azdEnvSet("PIWEB_CONTAINER", "$web");
  azdEnvSet("PIWEB_STATIC_ENDPOINT", webEndpoint.replace(/\/+$/, ""));

  process.stderr.write(`PIWEB_STATIC_ENDPOINT=${webEndpoint.replace(/\/+$/, "")}\n`);
  process.stderr.write("done. Run `azd deploy` again to apply PIWEB_* to the hosted agent.\n");
}

async function grantRole(scope, subscription, principalId) {
  const assignmentId = randomUUID();
  const url = `https://management.azure.com${scope}/providers/Microsoft.Authorization/roleAssignments/${assignmentId}?api-version=2022-04-01`;
  const roleDefinitionId = `/subscriptions/${subscription}/providers/Microsoft.Authorization/roleDefinitions/${STORAGE_BLOB_DATA_CONTRIBUTOR}`;
  const token = azdToken("https://management.azure.com/.default");
  const res = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ properties: { roleDefinitionId, principalId, principalType: "ServicePrincipal" } }),
  });
  const text = await res.text();
  if (res.ok) {
    process.stderr.write("granted: Storage Blob Data Contributor\n");
  } else if (res.status === 409 || /RoleAssignmentExists/.test(text)) {
    process.stderr.write("already granted: Storage Blob Data Contributor (no change)\n");
  } else {
    throw new Error(`HTTP ${res.status} PUT roleAssignments\n${text}`);
  }
}

async function readWebEndpoint(scope) {
  const url = `https://management.azure.com${scope}?api-version=2023-01-01`;
  const token = azdToken("https://management.azure.com/.default");
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status} GET storage account\n${await res.text()}`);
  const body = await res.json();
  return body?.properties?.primaryEndpoints?.web;
}

async function enableStaticWebsite(account) {
  const base = `https://${account}.blob.core.windows.net/?restype=service&comp=properties`;
  const token = azdToken("https://storage.azure.com/.default");
  const headers = { Authorization: `Bearer ${token}`, "x-ms-version": "2021-12-02" };

  const getRes = await fetch(base, { headers });
  if (!getRes.ok) {
    process.stderr.write(
      `warn: could not read blob service properties (HTTP ${getRes.status}); skipping static-website enable. ` +
        "Ensure static website is enabled on the account, or grant the deployer Storage Blob Data Contributor.\n",
    );
    return;
  }
  let xml = await getRes.text();
  const staticBlock =
    "<StaticWebsite><Enabled>true</Enabled><IndexDocument>index.html</IndexDocument><ErrorDocument404Path>index.html</ErrorDocument404Path></StaticWebsite>";
  if (/<StaticWebsite>[\s\S]*?<\/StaticWebsite>/.test(xml)) {
    xml = xml.replace(/<StaticWebsite>[\s\S]*?<\/StaticWebsite>/, staticBlock);
  } else {
    xml = xml.replace("</StorageServiceProperties>", `${staticBlock}</StorageServiceProperties>`);
  }

  const putRes = await fetch(base, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/xml" },
    body: xml,
  });
  if (putRes.ok) {
    process.stderr.write("static website: enabled ($web, index.html)\n");
  } else {
    process.stderr.write(
      `warn: could not enable static website (HTTP ${putRes.status}). ` +
        "Enable it manually on the storage account if reports 404.\n",
    );
  }
}

main().catch((e) => {
  process.stderr.write(`grant-storage-access: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
