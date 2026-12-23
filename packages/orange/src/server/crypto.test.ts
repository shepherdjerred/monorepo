import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  decryptCookieForAccount,
  encryptCookieForAccount,
  generateSessionToken,
  hashSessionToken,
  parseBase64UrlKey,
  timingSafeTokenEquals,
} from "./crypto.ts";

function makeTestKey(fillByte: number): Buffer {
  return Buffer.alloc(32, fillByte);
}

describe("parseBase64UrlKey", () => {
  test("parses a valid 32-byte base64url key", () => {
    const raw = randomBytes(32).toString("base64url");
    const key = parseBase64UrlKey(raw, "TEST_KEY");
    expect(key.length).toBe(32);
  });

  test("rejects keys shorter or longer than 32 bytes", () => {
    const shortRaw = Buffer.alloc(16, 1).toString("base64url");
    const longRaw = Buffer.alloc(48, 2).toString("base64url");
    expect(() => parseBase64UrlKey(shortRaw, "SHORT_KEY")).toThrow(
      "SHORT_KEY must decode to exactly 32 bytes",
    );
    expect(() => parseBase64UrlKey(longRaw, "LONG_KEY")).toThrow(
      "LONG_KEY must decode to exactly 32 bytes",
    );
  });
});

describe("encryptCookieForAccount / decryptCookieForAccount", () => {
  test("roundtrips plaintext cookie with matching AAD and randomizes IV", () => {
    const key = makeTestKey(7);
    const aad = "account:acct-123";
    const plaintext = "pg&cookie-value-001";

    const first = encryptCookieForAccount(plaintext, key, aad);
    const second = encryptCookieForAccount(plaintext, key, aad);

    expect(first).not.toBe(second);
    expect(first).not.toContain(plaintext);
    expect(decryptCookieForAccount(first, key, aad)).toBe(plaintext);
    expect(decryptCookieForAccount(second, key, aad)).toBe(plaintext);
  });

  test("rejects decryption when AAD does not match", () => {
    const key = makeTestKey(9);
    const encrypted = encryptCookieForAccount(
      "alice&cookie-001",
      key,
      "account:alice",
    );
    expect(() =>
      decryptCookieForAccount(encrypted, key, "account:bob"),
    ).toThrow();
  });

  test("rejects decryption with wrong key or tampered ciphertext", () => {
    const keyA = makeTestKey(11);
    const keyB = makeTestKey(12);
    const aad = "account:acct-1";
    const encrypted = encryptCookieForAccount("alice&cookie-002", keyA, aad);

    expect(() => decryptCookieForAccount(encrypted, keyB, aad)).toThrow();

    const parsed: unknown = JSON.parse(encrypted);
    expect(typeof parsed).toBe("object");
    const tampered = encrypted.replace(/"ct":"([^"]+)"/u, '"ct":"AAAA"');
    expect(() => decryptCookieForAccount(tampered, keyA, aad)).toThrow();
  });

  test("rejects unsupported payload version or malformed JSON", () => {
    const key = makeTestKey(15);
    expect(() => decryptCookieForAccount("{not-json", key, "aad")).toThrow();
    const badVersion = JSON.stringify({ v: 2, iv: "a", tag: "b", ct: "c" });
    expect(() => decryptCookieForAccount(badVersion, key, "aad")).toThrow();
  });
});

describe("session tokens and timing-safe comparison", () => {
  test("generates distinct URL-safe session tokens", () => {
    const tokenA = generateSessionToken();
    const tokenB = generateSessionToken();
    expect(tokenA.length).toBeGreaterThanOrEqual(40);
    expect(tokenA).not.toBe(tokenB);
    expect(/^[\w-]+$/u.test(tokenA)).toBe(true);
  });

  test("hashes session tokens deterministically with HMAC-SHA256", () => {
    const hmacKeyA = makeTestKey(21);
    const hmacKeyB = makeTestKey(22);
    const hash1 = hashSessionToken("session-token-1", hmacKeyA);
    const hash2 = hashSessionToken("session-token-1", hmacKeyA);
    const hashDiffToken = hashSessionToken("session-token-2", hmacKeyA);
    const hashDiffKey = hashSessionToken("session-token-1", hmacKeyB);

    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/u);
    expect(hash1).not.toBe(hashDiffToken);
    expect(hash1).not.toBe(hashDiffKey);
  });

  test("compares tokens in constant time", () => {
    expect(timingSafeTokenEquals("token-abc", "token-abc")).toBe(true);
    expect(timingSafeTokenEquals("token-abc", "token-abd")).toBe(false);
    expect(timingSafeTokenEquals("short", "much-longer-token")).toBe(false);
  });
});
