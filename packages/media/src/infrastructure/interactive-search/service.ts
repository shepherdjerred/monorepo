import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { ProviderRegistry } from "#automation/providers.ts";
import { queueOperation } from "#automation/store.ts";
import type { VariantDecisionClient } from "#automation/variants/decisions.ts";
import type { Database } from "#infrastructure/database.ts";
import type { FetchTransport } from "#integrations/http.ts";
import type { InteractiveSearchPort } from "#server/media/interactive-search-routes.ts";
import { readActiveDownloads } from "./downloads.ts";
import { runInteractiveReleaseGrab } from "./grab.ts";
import {
  testMediaProvider,
  type ProviderConnectionProbe,
} from "./provider-test.ts";
import { runInteractiveReleaseSearch } from "./search.ts";

export function createInteractiveSearchService(deps: {
  db: Database;
  cipher: CredentialCipher;
  providers: ProviderRegistry;
  decisionClient?: VariantDecisionClient | null | undefined;
  fetchTransport?: FetchTransport | undefined;
  probe?: ProviderConnectionProbe | undefined;
  now?: (() => Date) | undefined;
}): InteractiveSearchPort {
  return {
    searchReleases: (actor, mediaId, input) =>
      runInteractiveReleaseSearch(
        {
          db: deps.db,
          providers: deps.providers,
          cipher: deps.cipher,
          decisionClient: deps.decisionClient,
          now: deps.now,
        },
        actor,
        mediaId,
        input,
      ),
    grabRelease: (actor, mediaId, input) =>
      runInteractiveReleaseGrab<Prisma.TransactionClient>(
        { db: deps.db, cipher: deps.cipher, enqueue: queueOperation },
        actor,
        mediaId,
        input,
      ),
    activeDownloads: (actor) => readActiveDownloads(deps.db, actor, deps.now),
    testProvider: (actor, providerId) =>
      testMediaProvider(
        {
          db: deps.db,
          cipher: deps.cipher,
          fetchTransport: deps.fetchTransport,
          probe: deps.probe,
        },
        actor,
        providerId,
      ),
  };
}
