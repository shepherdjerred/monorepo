import { z } from "zod";

const RecordSchema = z.record(z.string(), z.unknown());
const SecretKeyRefSchema = z.object({
  name: z.string(),
  key: z.string(),
  optional: z.boolean().optional(),
});
const SecretRefSchema = z.object({
  name: z.string(),
  optional: z.boolean().optional(),
});
const SecretVolumeSchema = z.object({
  secretName: z.string(),
  optional: z.boolean().optional(),
  items: z.array(z.object({ key: z.string() })).optional(),
});
const HelmRconSchema = z.object({
  enabled: z.boolean().optional(),
  withGeneratedPassword: z.boolean().optional(),
  existingSecret: z.string().min(1),
  secretKey: z.string().min(1),
});

function addKey(
  into: Map<string, Set<string>>,
  secretName: string,
  key: string,
): void {
  let keys = into.get(secretName);
  if (keys === undefined) {
    keys = new Set();
    into.set(secretName, keys);
  }
  keys.add(key);
}

function recordSecretKeyRef(
  value: unknown,
  into: Map<string, Set<string>>,
  optionalRefs: string[],
  ownerSuffix: string,
): void {
  const skr = SecretKeyRefSchema.safeParse(value);
  if (!skr.success) return;
  if (skr.data.optional === true) {
    optionalRefs.push(
      `optional secretKeyRef ${skr.data.name}/${skr.data.key}${ownerSuffix} is forbidden; provision the secret or remove the reference`,
    );
    return;
  }
  addKey(into, skr.data.name, skr.data.key);
}

function recordSecretRef(
  value: unknown,
  optionalRefs: string[],
  ownerSuffix: string,
): void {
  const secretRef = SecretRefSchema.safeParse(value);
  if (!secretRef.success) return;
  if (secretRef.data.optional === true) {
    optionalRefs.push(
      `optional secretRef ${secretRef.data.name}${ownerSuffix} is forbidden; provision the secret or remove the reference`,
    );
  }
}

function recordSecretVolume(
  value: unknown,
  into: Map<string, Set<string>>,
  optionalRefs: string[],
  ownerSuffix: string,
): void {
  const secret = SecretVolumeSchema.safeParse(value);
  if (!secret.success) return;
  if (secret.data.optional === true) {
    optionalRefs.push(
      `optional secret volume ${secret.data.secretName}${ownerSuffix} is forbidden; mount secrets with optional: false`,
    );
  }
  for (const item of secret.data.items ?? [])
    addKey(into, secret.data.secretName, item.key);
}

function recordHelmRcon(value: unknown, into: Map<string, Set<string>>): void {
  // The Minecraft Helm chart consumes this secret internally. It has no
  // rendered secretKeyRef in the Argo Application valuesObject for us to find.
  const rcon = HelmRconSchema.safeParse(value);
  if (
    rcon.success &&
    rcon.data.enabled !== false &&
    rcon.data.withGeneratedPassword !== true
  ) {
    addKey(into, rcon.data.existingSecret, rcon.data.secretKey);
  }
}

/** Recursively collect specific secret-key consumption, including Helm RCON values. */
export function collectConsumption(
  node: unknown,
  into: Map<string, Set<string>>,
  optionalRefs: string[] = [],
  owner = "",
): void {
  if (Array.isArray(node)) {
    for (const value of node)
      collectConsumption(value, into, optionalRefs, owner);
    return;
  }
  const record = RecordSchema.safeParse(node);
  if (!record.success) return;
  const object = record.data;
  const ownerSuffix = owner === "" ? "" : ` on ${owner}`;

  recordSecretKeyRef(object["secretKeyRef"], into, optionalRefs, ownerSuffix);
  recordSecretRef(object["secretRef"], optionalRefs, ownerSuffix);
  recordSecretVolume(object["secret"], into, optionalRefs, ownerSuffix);
  recordHelmRcon(object["rcon"], into);

  for (const value of Object.values(object))
    collectConsumption(value, into, optionalRefs, owner);
}
