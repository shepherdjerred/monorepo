import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";

const AES_ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

const EncryptedPayloadSchema = z.object({
  v: z.literal(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
  ct: z.string().min(1),
});

export function parseBase64UrlKey(raw: string, label: string): Buffer {
  const buf = Buffer.from(raw, "base64url");
  if (buf.length !== KEY_BYTES) {
    throw new Error(
      `${label} must decode to exactly ${String(KEY_BYTES)} bytes`,
    );
  }
  return buf;
}

export function encryptCookieForAccount(
  plaintextCookie: string,
  key: Buffer,
  aadContext: string,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aadContext, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintextCookie, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    ct: encrypted.toString("base64url"),
  });
}

export function decryptCookieForAccount(
  serialized: string,
  key: Buffer,
  aadContext: string,
): string {
  const parsed = EncryptedPayloadSchema.parse(JSON.parse(serialized));
  const decipher = createDecipheriv(
    AES_ALGORITHM,
    key,
    Buffer.from(parsed.iv, "base64url"),
  );
  decipher.setAAD(Buffer.from(aadContext, "utf8"));
  decipher.setAuthTag(Buffer.from(parsed.tag, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.ct, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(rawToken: string, hmacKey: Buffer): string {
  return createHmac("sha256", hmacKey).update(rawToken, "utf8").digest("hex");
}

export function timingSafeTokenEquals(
  presented: string,
  expected: string,
): boolean {
  const a = createHmac("sha256", "hn-token-cmp").update(presented).digest();
  const b = createHmac("sha256", "hn-token-cmp").update(expected).digest();
  return timingSafeEqual(a, b);
}
