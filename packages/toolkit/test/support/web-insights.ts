import { vi } from "vitest";

export function getRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.toString() : input.url;
}

export function makeUrlMockFetch(
  impl: (url: string, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  const fn = async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ): Promise<Response> => impl(getRequestUrl(input), init);
  return Object.assign(fn, { preconnect: globalThis.fetch.preconnect });
}

export function makeRawMockFetch(
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => Promise<Response>,
): typeof fetch {
  return Object.assign(impl, { preconnect: globalThis.fetch.preconnect });
}

export function captureLogs(): string[] {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out.push(args.map(String).join(" "));
  });
  return out;
}

export function captureConsoleStreams(): {
  readonly out: string[];
  readonly err: string[];
} {
  const out = captureLogs();
  const err: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err.push(args.map(String).join(" "));
  });
  return { out, err };
}

export async function generateEphemeralRsaKeyPair(): Promise<{
  readonly privateKeyPem: string;
  readonly publicKey: CryptoKey;
}> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const bytes = new Uint8Array(pkcs8);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  const b64 = btoa(binary);
  const wrapped = b64.match(/.{1,64}/gu)?.join("\n") ?? b64;
  return {
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----\n`,
    publicKey: pair.publicKey,
  };
}

export function gscInspectAndSitemapResponse(
  url: string,
  submittedCount: string,
  indexedCount: string,
): Response | null {
  if (url.includes("/urlInspection/index:inspect")) {
    return Response.json({
      inspectionResult: {
        indexStatusResult: {
          verdict: "PASS",
          coverageState: "Submitted and indexed",
          indexingState: "INDEXING_ALLOWED",
        },
      },
    });
  }
  if (url.endsWith("/sitemaps")) {
    return Response.json({
      sitemap: [
        {
          path: "https://sjer.red/sitemap-index.xml",
          type: "sitemap",
          isPending: false,
          errors: "0",
          warnings: "0",
        },
      ],
    });
  }
  if (url.includes("/sitemaps/https%3A%2F%2Fsjer.red%2Fsitemap-index.xml")) {
    return Response.json({
      path: "https://sjer.red/sitemap-index.xml",
      type: "sitemap",
      contents: [
        { type: "web", submitted: submittedCount, indexed: indexedCount },
      ],
    });
  }
  return null;
}
