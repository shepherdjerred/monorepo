import { z } from "zod";
import { IntegrationError } from "./http.ts";

export const ProviderHashSchema = z
  .string()
  .regex(/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu)
  .transform((value) => value.toLowerCase());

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

export function checkedMagnet(value: string, hash: string): string {
  const parsed = new URL(value);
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
  return value;
}
