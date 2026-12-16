import path from "node:path";
import { hash } from "./onepassword-lib.ts";

export type OpReferenceEntry = {
  readonly source: string;
  readonly ref: string;
};

export type SnapshotItemSummary = {
  readonly ref: string;
  readonly title: string;
  readonly fields: readonly string[];
  readonly blankFields: readonly string[];
};

const OP_URI_RE = /^op:\/\/([^/]+)\/([^/]+)\/(.+)$/u;
const OPAQUE_1P_ID_RE = /^[a-z0-9]{26}$/u;

const CREDENTIAL_REGISTRY_FILES = [
  "packages/toolkit/src/lib/credential-registry.ts",
  "packages/toolkit/src/lib/brim/sync/credential-specs.ts",
  "packages/toolkit/src/lib/s3/credential-specs.ts",
  "packages/mc-harness/src/protocol/live.ts",
] as const;

const TOFU_ENV_FILES = [
  "packages/homelab/src/tofu/.env",
  "packages/homelab/src/tofu/service-account.env",
  "packages/homelab/src/tofu/argocd.env",
  "packages/homelab/src/tofu/backblaze-plan.env",
  "packages/homelab/src/tofu/google-plan.env",
] as const;

/** Resolve top-level `const NAME = "..."` and `${NAME}` string templates in a TS module. */
export function extractTsOpReferences(
  filePath: string,
  content: string,
): OpReferenceEntry[] {
  const constants = new Map<string, string>();
  for (const match of content.matchAll(
    /(?:export\s+)?const\s+([A-Z0-9_]+)\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)/gu,
  )) {
    const [, name, dq, sq, bt] = match;
    if (name === undefined) continue;
    const raw = dq ?? sq ?? bt;
    if (raw === undefined) continue;
    const resolved = raw.replaceAll(
      /\$\{([A-Z0-9_]+)\}/gu,
      (whole, key: string) => constants.get(key) ?? whole,
    );
    constants.set(name, resolved);
  }

  const refs: OpReferenceEntry[] = [];
  for (const match of content.matchAll(
    /(?:ref\s*:\s*|LIVE_TOKEN_OP_REF\s*=\s*)(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)/gu,
  )) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (raw === undefined) continue;
    const resolved = raw.replaceAll(
      /\$\{([A-Z0-9_]+)\}/gu,
      (whole, key: string) => constants.get(key) ?? whole,
    );
    if (resolved.startsWith("op://")) {
      refs.push({ source: filePath, ref: resolved });
    }
  }
  return refs;
}

/** Extract `KEY=op://...` references from an OpenTofu `.env` file. */
export function extractEnvOpReferences(
  filePath: string,
  content: string,
): OpReferenceEntry[] {
  const refs: OpReferenceEntry[] = [];
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (value.startsWith("op://")) {
      refs.push({ source: `${filePath}:${key}`, ref: value });
    }
  }
  return refs;
}

/** Collect homelab-vault `op://` references from toolkit credential-registry and tofu env files. */
export async function collectRepoOpReferences(
  repoRoot: string,
): Promise<OpReferenceEntry[]> {
  const refs: OpReferenceEntry[] = [];
  for (const relPath of CREDENTIAL_REGISTRY_FILES) {
    const content = await Bun.file(path.join(repoRoot, relPath)).text();
    refs.push(...extractTsOpReferences(relPath, content));
  }
  for (const relPath of TOFU_ENV_FILES) {
    const content = await Bun.file(path.join(repoRoot, relPath)).text();
    refs.push(...extractEnvOpReferences(relPath, content));
  }
  return refs;
}

/** Validate homelab-vault `op://` references against the hashed vault snapshot. */
export function validateRepoOpReferences(
  refs: readonly OpReferenceEntry[],
  byHash: Map<string, SnapshotItemSummary>,
  vaultId: string,
  errors: string[],
): number {
  let checked = 0;
  for (const { source, ref } of refs) {
    const match = OP_URI_RE.exec(ref);
    if (match === null) {
      errors.push(`malformed op:// reference "${ref}" in ${source}`);
      continue;
    }
    const [, vault, item, fieldPath] = match;
    if (vault !== vaultId || item === undefined || fieldPath === undefined) {
      continue; // non-homelab vaults (e.g. Personal, Admin, Tofu read-only) are outside this snapshot
    }
    checked += 1;
    const entry = byHash.get(hash(item));
    if (entry === undefined) {
      errors.push(
        `1Password item "${item}" referenced in ${source} not found in homelab vault snapshot. ` +
          `If it was just added or renamed, refresh the snapshot.`,
      );
      continue;
    }
    const fieldName = fieldPath.split("/").at(-1) ?? fieldPath;
    if (OPAQUE_1P_ID_RE.test(fieldName)) {
      errors.push(
        `opaque 1Password field ID "${fieldName}" in ${source} must use a semantic field label`,
      );
      continue;
    }
    const fieldHash = hash(fieldName);
    if (!entry.fields.includes(fieldHash)) {
      errors.push(
        `field "${fieldName}" on 1Password item "${item}" referenced in ${source} not found in vault snapshot.`,
      );
    } else if (entry.blankFields.includes(fieldHash)) {
      errors.push(
        `field "${fieldName}" on 1Password item "${item}" referenced in ${source} is BLANK in vault snapshot.`,
      );
    }
  }
  return checked;
}
