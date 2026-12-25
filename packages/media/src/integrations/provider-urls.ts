import { z } from "zod";
import { IntegrationError } from "./http.ts";

/** BEP 9 also allows a v1 hash as 32 base32 characters; Tokyo Toshokan still writes them. */
function hexHash(value: string): string {
  const hash = value.toLowerCase();
  if (!/^[a-z2-7]{32}$/u.test(hash)) return hash;
  let bits = 0n;
  for (const character of hash)
    bits =
      bits * 32n +
      BigInt(
        /\d/u.test(character)
          ? Number(character) + 24
          : (character.codePointAt(0) ?? 0) - 97,
      );
  return bits.toString(16).padStart(40, "0");
}

export const ProviderHashSchema = z
  .string()
  .regex(/^(?:[a-f\d]{40}|[a-f\d]{64}|[a-z2-7]{32})$/iu)
  .transform(hexHash);

export function sameOriginUrl(value: string, base: string): URL {
  const url = new URL(value, base);
  if (
    url.origin !== new URL(base).origin ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== ""
  )
    throw new IntegrationError("provider", "invalid-response");
  return url;
}

export function magnetFor(hash: string, name: string): string {
  ProviderHashSchema.parse(hash);
  return `magnet:?${new URLSearchParams({ xt: hash.length === 40 ? `urn:btih:${hash}` : `urn:btmh:1220${hash}`, dn: name }).toString()}`;
}

/** The listing's own magnet with its v1 hash in hex, which is the only form accepted later. */
export function checkedMagnet(value: string, hash: string): string {
  const magnet = value.replaceAll(
    /(urn(?::|%3a)btih(?::|%3a))([a-z2-7]{32})(?=&|$)/giu,
    (_, prefix: string, encoded: string) => `${prefix}${hexHash(encoded)}`,
  );
  const parsed = new URL(magnet);
  if (
    parsed.protocol !== "magnet:" ||
    !parsed.searchParams
      .getAll("xt")
      .some(
        (xt) =>
          xt.toLowerCase() === `urn:btih:${hash}` ||
          xt.toLowerCase() === `urn:btmh:1220${hash}`,
      )
  )
    throw new IntegrationError("provider", "invalid-response");
  return magnet;
}
