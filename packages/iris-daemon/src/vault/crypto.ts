import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { machineToken } from "@shepherdjerred/console-server";
import { z } from "zod";
import {
  type VaultItemKind,
  type VaultPayload,
  VaultPayloadSchema,
} from "./types.ts";

const EnvelopeSchema = z.object({
  v: z.literal(1),
  iv: z.string().min(1),
  ct: z.string().min(1),
  tag: z.string().min(1),
});

const ErrnoSchema = z.looseObject({ code: z.string() });

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateOpaqueId(prefix: string, bytes = 16): string {
  return `${prefix}_${randomBytes(bytes).toString("base64url")}`;
}

export function generateToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export async function ensureMasterKey(keyPath: string): Promise<Buffer> {
  await mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  try {
    const fileText = await readFile(keyPath, "utf8");
    const buf = Buffer.from(fileText.trim(), "base64");
    if (buf.length !== 32) {
      throw new Error(`Invalid master key length at ${keyPath}`);
    }
    return buf;
  } catch (error) {
    const parsedErr = ErrnoSchema.safeParse(error);
    if (parsedErr.success && parsedErr.data.code === "ENOENT") {
      const key = randomBytes(32);
      await writeFile(keyPath, `${key.toString("base64")}\n`, { mode: 0o600 });
      await chmod(keyPath, 0o600);
      return key;
    }
    throw error;
  }
}

export async function ensureFileToken(
  tokenPath: string,
  prefix: string,
): Promise<string> {
  await mkdir(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  try {
    const fileText = await readFile(tokenPath, "utf8");
    const existing = fileText.trim();
    if (existing.length >= 24) return existing;
  } catch {
    // create below
  }
  const token = generateToken(prefix);
  await writeFile(tokenPath, `${token}\n`, { mode: 0o600 });
  await chmod(tokenPath, 0o600);
  return token;
}

export function encryptVaultPayload(
  key: Buffer,
  itemId: string,
  kind: VaultItemKind,
  payload: VaultPayload,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${itemId}:${kind}`, "utf8"));
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    ct: encrypted.toString("base64"),
    tag: tag.toString("base64"),
  });
}

export function decryptVaultPayload(
  key: Buffer,
  itemId: string,
  kind: VaultItemKind,
  envelopeJson: string,
): VaultPayload {
  const env = EnvelopeSchema.parse(JSON.parse(envelopeJson));
  const iv = Buffer.from(env.iv, "base64");
  const ct = Buffer.from(env.ct, "base64");
  const tag = Buffer.from(env.tag, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(`${itemId}:${kind}`, "utf8"));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ct),
    decipher.final(),
  ]).toString("utf8");
  return VaultPayloadSchema.parse(JSON.parse(plaintext));
}

/**
 * Constant-time token verification delegated strictly to `@shepherdjerred/console-server`'s
 * `machineToken` helper (single owner of `timingSafeEqual` across the repository).
 */
export async function verifySecretToken(
  supplied: string | null | undefined,
  expected: string,
): Promise<boolean> {
  if (
    supplied === null ||
    supplied === undefined ||
    supplied.trim().length === 0 ||
    expected.length === 0
  ) {
    return false;
  }
  const scheme = machineToken({
    credentials: [{ id: "vault-token", token: expected, scopes: ["vault"] }],
  });
  try {
    const identity = await scheme({
      request: new Request("http://vault.local/auth", {
        headers: { authorization: `Bearer ${supplied.trim()}` },
      }),
      peerAddress: null,
    });
    return identity?.kind === "machine";
  } catch {
    return false;
  }
}
