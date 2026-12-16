import path from "node:path";
import { z } from "zod";
import { CONSOLES } from "../console-stack-rules.ts";
import { CONSOLE_UNREGISTERED_ALLOWLIST } from "./rules.ts";
import {
  hash1p,
  recordAllowlistResult,
  scanFiles,
  type GateReport,
} from "./helpers.ts";
import {
  CDK8S_ARGO_AUTOMATED_ALLOWLIST,
  CDK8S_BESPOKE_DEPLOYMENT_ALLOWLIST,
  CDK8S_NDOTS_ALLOWLIST,
  CDK8S_RAW_RECIPE_ALLOWLIST,
  SCHEDULER_SET_INTERVAL_ALLOWLIST,
} from "./infra-allowlists.ts";
import { CAPABILITY_MATRIX } from "./matrix.ts";

const PERSONAL_APP_KEYS = new Set(["media", "tasknotes"]);
const OP_URI_RE = /^op:\/\/([^/]+)\/([^/]+)\/(.+)$/u;
const OPAQUE_1P_ID_RE = /^[a-z0-9]{26}$/u;
const HOMELAB_VAULT_ID = "v64ocnykdqju4ui6j6pua56xw4";

const VaultSnapshotSchema = z.object({
  items: z.array(
    z.object({
      ref: z.string(),
      title: z.string(),
      fields: z.array(z.string()),
      blankFields: z.array(z.string()),
    }),
  ),
});

type VaultSnapshotItem = z.infer<typeof VaultSnapshotSchema>["items"][number];

export async function runConsoleGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const toolLinksText = await Bun.file(
    path.join(root, "packages/ops-model/src/tool-links.ts"),
  ).text();
  const appHostsBlock =
    /export const APP_HOSTS\s*=\s*\{([\s\S]*?)\}\s*as const/u.exec(
      toolLinksText,
    )?.[1] ?? "";
  const registeredConsoleIds = new Set(CONSOLES.map((entry) => entry.id));

  const missingConsoles: string[] = [];
  for (const match of appHostsBlock.matchAll(/^\s*([a-zA-Z0-9]+)\s*:/gmu)) {
    const rawKey = match[1];
    if (rawKey === undefined || PERSONAL_APP_KEYS.has(rawKey)) continue;
    const kebab = rawKey
      .replaceAll(/([a-z0-9])([A-Z])/gu, "$1-$2")
      .toLowerCase();
    if (!registeredConsoleIds.has(kebab)) missingConsoles.push(kebab);
  }

  for (const entry of CONSOLES) {
    const pkgFile = Bun.file(path.join(root, entry.directory, "package.json"));
    if (!(await pkgFile.exists())) {
      violations.push(
        `Console "${entry.id}" directory missing package.json: ${entry.directory}`,
      );
    }
  }

  const allowlistedCount = recordAllowlistResult({
    label: "console-registry",
    observed: missingConsoles,
    allowlist: CONSOLE_UNREGISTERED_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "console",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `${String(CONSOLES.length)} registered in CONSOLES, ${String(allowlistedCount)} allowlisted`,
  };
}

function validateOpUri(input: {
  readonly relPath: string;
  readonly value: string;
  readonly byHash: ReadonlyMap<string, VaultSnapshotItem>;
  readonly violations: string[];
}): boolean {
  const match = OP_URI_RE.exec(input.value);
  if (match === null) return false;
  const [, vault, item, fieldPath] = match;
  if (
    vault !== HOMELAB_VAULT_ID ||
    item === undefined ||
    fieldPath === undefined
  ) {
    return false;
  }
  const field = fieldPath.split("/").at(-1) ?? fieldPath;
  if (OPAQUE_1P_ID_RE.test(field)) {
    input.violations.push(
      `Opaque 1Password field ID "${field}" in ${input.relPath}; use semantic field name`,
    );
  }
  const snapItem = input.byHash.get(hash1p(item));
  if (snapItem === undefined) {
    input.violations.push(
      `1Password item "${item}" in ${input.relPath} not found in vault snapshot`,
    );
  } else if (!snapItem.fields.includes(hash1p(field))) {
    input.violations.push(
      `1Password field "${field}" on "${item}" in ${input.relPath} not found in vault snapshot`,
    );
  }
  return true;
}

function extractTsOpValues(content: string): string[] {
  const constants = new Map<string, string>();
  for (const m of content.matchAll(
    /(?:export\s+)?const\s+([A-Z0-9_]+)\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)/gu,
  )) {
    const name = m[1];
    const raw = m[2] ?? m[3] ?? m[4];
    if (name === undefined || raw === undefined) continue;
    constants.set(
      name,
      raw.replaceAll(
        /\$\{([A-Z0-9_]+)\}/gu,
        (w, k: string) => constants.get(k) ?? w,
      ),
    );
  }
  const values: string[] = [];
  for (const m of content.matchAll(
    /(?:ref\s*:\s*|LIVE_TOKEN_OP_REF\s*=\s*)(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)/gu,
  )) {
    const raw = m[1] ?? m[2] ?? m[3];
    if (raw === undefined) continue;
    values.push(
      raw.replaceAll(
        /\$\{([A-Z0-9_]+)\}/gu,
        (w, k: string) => constants.get(k) ?? w,
      ),
    );
  }
  return values;
}

function extractEnvOpValues(content: string): string[] {
  const values: string[] = [];
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq !== -1) values.push(line.slice(eq + 1).trim());
  }
  return values;
}

async function checkCdk8sOnePasswordSource(
  root: string,
  violations: string[],
): Promise<void> {
  const cdk8sFiles = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/**/*.ts",
  );
  for (const relPath of cdk8sFiles) {
    if (
      relPath === "packages/homelab/src/cdk8s/src/misc/onepassword-vault.ts"
    ) {
      continue;
    }
    const text = await Bun.file(path.join(root, relPath)).text();
    if (text.includes("new OnePasswordItem(")) {
      violations.push(
        `Raw new OnePasswordItem() in ${relPath}; use onePasswordSecret() from misc/onepassword-vault.ts`,
      );
    }
    if (
      /(?:fromSecretValue|Volume\.fromSecret)[\s\S]{0,200}optional:\s*true/u.test(
        text,
      )
    ) {
      violations.push(
        `Forbidden optional: true secret reference in ${relPath}`,
      );
    }
  }
}

async function checkOpFileRefs(input: {
  readonly root: string;
  readonly files: readonly string[];
  readonly extract: (content: string) => string[];
  readonly byHash: ReadonlyMap<string, VaultSnapshotItem>;
  readonly violations: string[];
}): Promise<number> {
  let checked = 0;
  for (const relPath of input.files) {
    const content = await Bun.file(path.join(input.root, relPath)).text();
    for (const value of input.extract(content)) {
      if (
        validateOpUri({
          relPath,
          value,
          byHash: input.byHash,
          violations: input.violations,
        })
      ) {
        checked += 1;
      }
    }
  }
  return checked;
}

export async function runOnePasswordGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  await checkCdk8sOnePasswordSource(root, violations);

  const snapshot = VaultSnapshotSchema.parse(
    await Bun.file(
      path.join(
        root,
        "packages/homelab/src/cdk8s/onepassword-vault-snapshot.json",
      ),
    ).json(),
  );
  const byHash = new Map<string, VaultSnapshotItem>();
  for (const item of snapshot.items) {
    byHash.set(item.ref, item);
    byHash.set(item.title, item);
  }

  const tsChecked = await checkOpFileRefs({
    root,
    files: [
      "packages/toolkit/src/lib/credential-registry.ts",
      "packages/toolkit/src/lib/brim/sync/credential-specs.ts",
      "packages/toolkit/src/lib/s3/credential-specs.ts",
      "packages/mc-harness/src/protocol/live.ts",
    ],
    extract: extractTsOpValues,
    byHash,
    violations,
  });
  const envChecked = await checkOpFileRefs({
    root,
    files: [
      "packages/homelab/src/tofu/.env",
      "packages/homelab/src/tofu/service-account.env",
      "packages/homelab/src/tofu/argocd.env",
      "packages/homelab/src/tofu/backblaze-plan.env",
      "packages/homelab/src/tofu/google-plan.env",
    ],
    extract: extractEnvOpValues,
    byHash,
    violations,
  });
  const checkedRefs = tsChecked + envChecked;

  return {
    id: "onepassword",
    ok: violations.length === 0,
    violations,
    staleAllowlist: [],
    allowlistedCount: 0,
    summary: `0 raw OnePasswordItem, 0 optional secret refs, ${String(checkedRefs)} toolkit/tofu op:// refs verified`,
  };
}

function isBespokeFirstPartyCandidate(relPath: string): boolean {
  const excluded = [
    "/argo-applications/",
    "/monitoring/",
    "/postgres/",
    "/torrents/",
    "/home/",
    "/media/plex",
    "/media/seerr",
    "/media/maintainerr",
    "/media/tautulli",
    "/stash/",
    "/syncthing/",
    "/pinchtab/",
    "/buildkitd",
    "/cluster-baseline/",
  ];
  return !excluded.some((segment) => relPath.includes(segment));
}

async function matchingFiles(
  root: string,
  relPaths: readonly string[],
  predicate: (text: string, relPath: string) => boolean,
): Promise<string[]> {
  const hits: string[] = [];
  for (const relPath of relPaths) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (predicate(text, relPath)) hits.push(relPath);
  }
  return hits;
}

export async function runCdk8sGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const argoFiles = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/resources/argo-applications/**/*.ts",
  );
  const automatedHits = await matchingFiles(root, argoFiles, (text) =>
    /automated:\s*\{\s*\}/u.test(text),
  );
  let allowlistedCount = recordAllowlistResult({
    label: "argo-automated-empty",
    observed: automatedHits,
    allowlist: CDK8S_ARGO_AUTOMATED_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  const cdk8sFiles = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/**/*.ts",
  );
  const rawRecipeHits = await matchingFiles(
    root,
    cdk8sFiles,
    (text, relPath) =>
      relPath !== "packages/homelab/src/cdk8s/src/versions.ts" &&
      relPath !==
        "packages/homelab/src/cdk8s/src/ordinary-delivery-image-bindings.ts" &&
      text.includes(":delivery-recipe"),
  );
  allowlistedCount += recordAllowlistResult({
    label: "raw-delivery-recipe",
    observed: rawRecipeHits,
    allowlist: CDK8S_RAW_RECIPE_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  const bespokeCandidates = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/{resources,cdk8s-charts}/**/*.ts",
    isBespokeFirstPartyCandidate,
  );
  const bespokeHits = await matchingFiles(root, bespokeCandidates, (text) =>
    /\bnew\s+Deployment\s*\(/u.test(text),
  );
  allowlistedCount += recordAllowlistResult({
    label: "bespoke-deployment",
    observed: bespokeHits,
    allowlist: CDK8S_BESPOKE_DEPLOYMENT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  const missingNdots = await matchingFiles(
    root,
    [
      "packages/homelab/src/cdk8s/src/misc/first-party/web-service.ts",
      "packages/homelab/src/cdk8s/src/misc/first-party/worker.ts",
    ],
    (text) => !/ndots/u.test(text),
  );
  allowlistedCount += recordAllowlistResult({
    label: "first-party-ndots-2",
    observed: missingNdots,
    allowlist: CDK8S_NDOTS_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "cdk8s",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `ArgoCD syncPolicy, firstPartyImageRecipe(), FirstParty constructs, and ndots: 2 checked (${String(allowlistedCount)} shrinking allowlist entries)`,
  };
}

export async function runSchedulerGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const hostedWorkspaces = CAPABILITY_MATRIX.filter(
    (entry) =>
      entry.workloadClass === "console" ||
      entry.workloadClass === "hosted-web" ||
      entry.workloadClass === "hosted-worker",
  ).map((entry) => entry.workspace);

  const observed: string[] = [];
  for (const workspace of hostedWorkspaces) {
    const files = await scanFiles(
      root,
      `${workspace}/src/**/*.{ts,tsx}`,
      (relPath) =>
        !relPath.includes("/client/") &&
        !relPath.includes("/browser/") &&
        !relPath.includes("/components/") &&
        !relPath.includes("/ui/") &&
        !relPath.startsWith("packages/temporal/src/activities/") &&
        relPath !== "packages/temporal/src/shared/agent/agent-subprocess.ts",
    );
    observed.push(
      ...(await matchingFiles(root, files, (text) =>
        /\bsetInterval\s*\(/u.test(text),
      )),
    );
  }

  const allowlistedCount = recordAllowlistResult({
    label: "server-setInterval",
    observed,
    allowlist: SCHEDULER_SET_INTERVAL_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "scheduler",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `${String(hostedWorkspaces.length)} hosted workspaces scanned, ${String(allowlistedCount)} documented process-local timers allowlisted`,
  };
}
