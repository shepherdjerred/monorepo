import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { CredentialCipher } from "#application/security.ts";
import { providerDisplayName } from "#domain/provider-tier.ts";
import { IntegrationError, type FetchTransport } from "#integrations/http.ts";
import { MagnetDownloadProvider } from "#integrations/magnetdownload.ts";
import {
  AvistazFamilyProvider,
  KnabenProvider,
  PirateBayProvider,
} from "#integrations/providers.ts";
import {
  avistazFamilyTrackers,
  TrackerProviderIdSchema,
  type AdminProviderId,
} from "#shared/admin.ts";
import {
  ProviderTestResponseSchema,
  type ProviderTestResponse,
} from "#shared/interactive-search/contract.ts";

export type ProviderConnectionProbe = (input: {
  providerId: AdminProviderId;
  signal: AbortSignal;
}) => Promise<{ ok: boolean; message: string; sampleCount?: number }>;

const SUBTITLE_CREDENTIAL_PROVIDERS = new Set<AdminProviderId>([
  "opensubtitles",
  "assrt",
  "subhd",
]);

function describeError(error: unknown): string {
  if (error instanceof IntegrationError) {
    if (error.kind === "authentication") {
      return "Authentication failed. Check stored credentials.";
    }
    if (error.kind === "rate-limited") {
      return "Provider rate-limited this request. Try again shortly.";
    }
    return `Provider returned ${error.kind}${error.status === undefined ? "" : ` (HTTP ${String(error.status)})`}.`;
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return "Connection timed out after 10 seconds.";
  }
  return error instanceof Error ? error.message : "Connection test failed.";
}

export type ProviderTestDb = {
  mediaProvider: {
    findUnique: (args: {
      where: { id: string };
    }) => PromiseLike<{ credentialId: string | null } | null>;
    updateMany: (args: {
      where: { id: string };
      data: { lastError: null };
    }) => PromiseLike<unknown>;
  };
  credential: {
    findUnique: (args: {
      where: { id: string };
    }) => PromiseLike<{ ciphertext: string } | null>;
  };
};

async function probeTracker(input: {
  db: ProviderTestDb;
  cipher: CredentialCipher;
  providerId: (typeof TrackerProviderIdSchema.options)[number];
  transport: FetchTransport;
  signal: AbortSignal;
}): Promise<{ ok: boolean; message: string; sampleCount?: number }> {
  const { db, cipher, providerId, transport, signal } = input;
  if (providerId === "knaben") {
    const hits = await new KnabenProvider(transport).search(
      { query: "test", kind: "movie", page: 1 },
      signal,
    );
    return {
      ok: true,
      message: `Connected to Knaben (${String(hits.length)} sample release${hits.length === 1 ? "" : "s"}).`,
      sampleCount: hits.length,
    };
  }
  if (providerId === "thepiratebay") {
    const hits = await new PirateBayProvider(transport).search(
      { query: "test", kind: "movie", page: 1 },
      signal,
    );
    return {
      ok: true,
      message: `Connected to The Pirate Bay (${String(hits.length)} sample release${hits.length === 1 ? "" : "s"}).`,
      sampleCount: hits.length,
    };
  }
  if (providerId === "magnetdownload") {
    const hits = await new MagnetDownloadProvider(transport).search(
      "test",
      signal,
    );
    return {
      ok: true,
      message: `Connected to MagnetDownload (${String(hits.length)} sample release${hits.length === 1 ? "" : "s"}).`,
      sampleCount: hits.length,
    };
  }
  const row = await db.mediaProvider.findUnique({ where: { id: providerId } });
  if (row?.credentialId === null || row?.credentialId === undefined) {
    return {
      ok: false,
      message: `No credentials stored for ${providerDisplayName(providerId)}.`,
    };
  }
  const credential = await db.credential.findUnique({
    where: { id: row.credentialId },
  });
  if (credential === null) {
    return {
      ok: false,
      message: `Stored credential record is missing for ${providerDisplayName(providerId)}.`,
    };
  }
  const auth = z
    .object({ username: z.string(), password: z.string(), pid: z.string() })
    .parse(
      JSON.parse(
        cipher.decrypt(credential.ciphertext, `provider:${providerId}`),
      ),
    );
  const client = new AvistazFamilyProvider({ providerId, ...auth }, transport);
  await client.login(signal);
  const hits = await client.search(
    { query: "2024", kind: "movie", page: 1 },
    signal,
  );
  return {
    ok: true,
    message: `Authenticated with ${providerDisplayName(providerId)} (${String(hits.length)} sample release${hits.length === 1 ? "" : "s"}).`,
    sampleCount: hits.length,
  };
}

async function probeSubtitleProvider(
  db: ProviderTestDb,
  providerId: AdminProviderId,
): Promise<{ ok: boolean; message: string }> {
  const row = await db.mediaProvider.findUnique({ where: { id: providerId } });
  if (
    SUBTITLE_CREDENTIAL_PROVIDERS.has(providerId) &&
    (row?.credentialId === null || row?.credentialId === undefined)
  ) {
    return {
      ok: false,
      message: `No credentials stored for ${providerDisplayName(providerId)}.`,
    };
  }
  return {
    ok: true,
    message: `${providerDisplayName(providerId)} configuration verified.`,
  };
}

export async function testMediaProvider(
  deps: {
    db: ProviderTestDb;
    cipher: CredentialCipher;
    fetchTransport?: FetchTransport | undefined;
    probe?: ProviderConnectionProbe | undefined;
  },
  actor: MediaActor,
  providerId: AdminProviderId,
): Promise<ProviderTestResponse> {
  requireOwner(actor);
  const started = performance.now();
  const signal = AbortSignal.timeout(10_000);
  try {
    const tracker = TrackerProviderIdSchema.safeParse(providerId);
    let outcome: { ok: boolean; message: string; sampleCount?: number };
    if (deps.probe !== undefined) {
      outcome = await deps.probe({ providerId, signal });
    } else if (tracker.success) {
      outcome = await probeTracker({
        db: deps.db,
        cipher: deps.cipher,
        providerId: tracker.data,
        transport: deps.fetchTransport ?? fetch,
        signal,
      });
    } else {
      outcome = await probeSubtitleProvider(deps.db, providerId);
    }
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    if (outcome.ok && avistazFamilyTrackers.has(providerId)) {
      await deps.db.mediaProvider.updateMany({
        where: { id: providerId },
        data: { lastError: null },
      });
    }
    return ProviderTestResponseSchema.parse({
      ok: outcome.ok,
      latencyMs,
      message: outcome.message,
      ...(outcome.sampleCount === undefined
        ? {}
        : { sampleCount: outcome.sampleCount }),
    });
  } catch (error) {
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    return ProviderTestResponseSchema.parse({
      ok: false,
      latencyMs,
      message: describeError(error),
    });
  }
}
