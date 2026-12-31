import { z } from "zod";
import { MS_GRAPH_REQUIRED_SCOPES } from "./ms-graph-auth.ts";
import { sleepAbortable } from "./poll-loop.ts";
import type {
  AccountConnectionConfig,
  FetchDeltaResult,
  FolderInfo,
  FolderSyncCursor,
  IdleEvent,
  IdleHandle,
  MailboxTransport,
  MoveMessageRequest,
  MoveMessageResult,
  RawTransportMessage,
} from "./types.ts";

const GraphFolderSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  totalItemCount: z.number().int().optional(),
});

const GraphFolderListSchema = z.object({
  value: z.array(GraphFolderSchema),
});

const GraphDeltaMessageSchema = z.object({
  id: z.string(),
  receivedDateTime: z.string().optional(),
  "@removed": z.unknown().optional(),
});

const GraphDeltaResponseSchema = z.object({
  value: z.array(GraphDeltaMessageSchema),
  "@odata.nextLink": z.string().optional(),
  "@odata.deltaLink": z.string().optional(),
});

const MAX_GRAPH_DELTA_PAGES = 20;

/** Stable positive 31-bit integer UID derived from a Microsoft Graph message ID. */
function stableGraphUid(providerMessageId: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < providerMessageId.length; i += 1) {
    hash ^= providerMessageId.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  const positive = hash & 0x7f_ff_ff_ff;
  return positive === 0 ? 1 : positive;
}

const GraphMoveResponseSchema = z.object({
  id: z.string(),
});

export type MicrosoftGraphTransportOptions = {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>;
};

function requireOAuthToken(account: AccountConnectionConfig): string {
  if (account.credentials.authMode !== "xoauth2") {
    throw new Error(
      `MicrosoftGraphTransport requires xoauth2 credentials for ${account.emailAddress}`,
    );
  }
  return account.credentials.accessToken;
}

/**
 * Swappable Microsoft Graph adapter for Outlook/Live and Georgia Tech M365.
 * Uses `Mail.ReadWrite` for read + non-destructive `POST /messages/{id}/move` only;
 * intentionally omits any `DELETE` / expunge method.
 */
export class MicrosoftGraphTransport implements MailboxTransport {
  readonly transportKey = "ms_graph" as const;
  readonly requiredScopes = MS_GRAPH_REQUIRED_SCOPES;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<boolean>;

  constructor(options: MicrosoftGraphTransportOptions = {}) {
    this.baseUrl = (
      options.baseUrl ?? "https://graph.microsoft.com/v1.0"
    ).replace(/\/$/u, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 20_000;
    this.sleep = options.sleep ?? sleepAbortable;
  }

  private async requestJsonUrl(
    account: AccountConnectionConfig,
    url: string,
    init?: RequestInit,
  ): Promise<unknown> {
    const token = requireOAuthToken(account);
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await this.fetchImpl(url, {
      ...init,
      headers,
    });
    if (!response.ok) {
      throw new Error(
        `Microsoft Graph ${init?.method ?? "GET"} ${url} failed with ${String(response.status)}`,
      );
    }
    return response.json();
  }

  private async requestJson(
    account: AccountConnectionConfig,
    path: string,
    init?: RequestInit,
  ): Promise<unknown> {
    return this.requestJsonUrl(account, `${this.baseUrl}${path}`, init);
  }

  private async resolveFolderId(
    account: AccountConnectionConfig,
    folderPath: string,
  ): Promise<string | undefined> {
    const raw = await this.requestJson(account, "/me/mailFolders?$top=100");
    const parsed = GraphFolderListSchema.parse(raw);
    const normalized = folderPath.trim().toLowerCase();
    const match = parsed.value.find(
      (folder) =>
        folder.displayName.trim().toLowerCase() === normalized ||
        folder.id.toLowerCase() === normalized,
    );
    return match?.id;
  }

  private async firstDeltaUrl(
    account: AccountConnectionConfig,
    folderPath: string,
  ): Promise<string> {
    const folderId = await this.resolveFolderId(account, folderPath);
    // The poller skips an optional folder that does not exist yet.
    if (folderId === undefined) {
      throw new Error(`Mail folder not found: ${folderPath}`);
    }
    return `${this.baseUrl}/me/mailFolders/${encodeURIComponent(folderId)}/messages/delta?$select=id,receivedDateTime`;
  }

  async listFolders(
    account: AccountConnectionConfig,
  ): Promise<readonly FolderInfo[]> {
    const raw = await this.requestJson(account, "/me/mailFolders?$top=100");
    const parsed = GraphFolderListSchema.parse(raw);
    return parsed.value.map((folder) => ({
      path: folder.displayName,
      delimiter: "/",
      totalMessages: folder.totalItemCount,
    }));
  }

  private async collectDeltaItems(
    account: AccountConnectionConfig,
    startUrl: string,
    initialDeltaLink: string | null,
  ): Promise<{
    readonly items: z.infer<typeof GraphDeltaMessageSchema>[];
    readonly deltaLink: string | null;
  }> {
    const items: z.infer<typeof GraphDeltaMessageSchema>[] = [];
    let latestDeltaLink: string | null = initialDeltaLink;
    let nextUrl: string | undefined = startUrl;
    let pages = 0;

    while (nextUrl !== undefined && pages < MAX_GRAPH_DELTA_PAGES) {
      const rawDelta = await this.requestJsonUrl(account, nextUrl);
      const parsed = GraphDeltaResponseSchema.parse(rawDelta);
      for (const item of parsed.value) {
        if (item["@removed"] === undefined) {
          items.push(item);
        }
      }
      if (parsed["@odata.deltaLink"] !== undefined) {
        latestDeltaLink = parsed["@odata.deltaLink"];
      }
      nextUrl = parsed["@odata.nextLink"];
      pages += 1;
    }

    return { items, deltaLink: latestDeltaLink };
  }

  private async fetchMimeMessage(
    token: string,
    folderPath: string,
    item: z.infer<typeof GraphDeltaMessageSchema>,
  ): Promise<RawTransportMessage | null> {
    const mimeResponse = await this.fetchImpl(
      `${this.baseUrl}/me/messages/${encodeURIComponent(item.id)}/$value`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (mimeResponse.status === 404) {
      return null;
    }
    if (!mimeResponse.ok) {
      throw new Error(
        `Microsoft Graph MIME fetch for ${item.id} failed with ${String(mimeResponse.status)}`,
      );
    }
    const rawBytes = new Uint8Array(await mimeResponse.arrayBuffer());
    return {
      uid: stableGraphUid(item.id),
      providerMessageId: item.id,
      folderPath,
      rawBytes,
      receivedAt:
        item.receivedDateTime === undefined
          ? undefined
          : new Date(item.receivedDateTime),
    };
  }

  async fetchDelta(
    account: AccountConnectionConfig,
    cursor: FolderSyncCursor,
  ): Promise<FetchDeltaResult> {
    const token = requireOAuthToken(account);
    const trimmedDeltaLink = cursor.deltaLink?.trim();
    const existingDeltaLink =
      trimmedDeltaLink !== undefined && trimmedDeltaLink.length > 0
        ? trimmedDeltaLink
        : undefined;

    const startUrl =
      existingDeltaLink ??
      (await this.firstDeltaUrl(account, cursor.folderPath));

    const { items, deltaLink } = await this.collectDeltaItems(
      account,
      startUrl,
      existingDeltaLink ?? null,
    );

    const messages: RawTransportMessage[] = [];
    let highestUid = cursor.lastSeenUid;

    for (const item of items) {
      const msg = await this.fetchMimeMessage(token, cursor.folderPath, item);
      if (msg === null) {
        continue;
      }
      highestUid = Math.max(highestUid, msg.uid);
      messages.push(msg);
    }

    return {
      uidValidityReset: false,
      messages,
      cursor: {
        folderPath: cursor.folderPath,
        uidValidity: cursor.uidValidity,
        highestModSeq: cursor.highestModSeq,
        lastSeenUid: highestUid,
        deltaLink,
      },
    };
  }

  startIdle(
    _account: AccountConnectionConfig,
    folderPath: string,
    onEvent: (event: IdleEvent) => void | Promise<void>,
  ): Promise<IdleHandle> {
    const abortController = new AbortController();
    void (async () => {
      while (await this.sleep(this.pollIntervalMs, abortController.signal)) {
        await onEvent({ folderPath, reason: "poll" });
      }
    })();

    return Promise.resolve({
      getMode: () => "short_poll" as const,
      stop: () => {
        abortController.abort();
        return Promise.resolve();
      },
    });
  }

  async ensureFolder(
    account: AccountConnectionConfig,
    folderPath: string,
  ): Promise<void> {
    const existing = await this.resolveFolderId(account, folderPath);
    if (existing !== undefined) {
      return;
    }
    await this.requestJson(account, "/me/mailFolders", {
      method: "POST",
      body: JSON.stringify({ displayName: folderPath }),
    });
  }

  async moveMessage(
    account: AccountConnectionConfig,
    request: MoveMessageRequest,
  ): Promise<MoveMessageResult> {
    if (request.providerMessageId === undefined) {
      throw new Error(
        "MicrosoftGraphTransport.moveMessage requires providerMessageId",
      );
    }
    let destinationId = await this.resolveFolderId(
      account,
      request.targetFolder,
    );
    if (destinationId === undefined) {
      const created = GraphFolderSchema.parse(
        await this.requestJson(account, "/me/mailFolders", {
          method: "POST",
          body: JSON.stringify({ displayName: request.targetFolder }),
        }),
      );
      destinationId = created.id;
    }

    const moved = GraphMoveResponseSchema.parse(
      await this.requestJson(
        account,
        `/me/messages/${encodeURIComponent(request.providerMessageId)}/move`,
        {
          method: "POST",
          body: JSON.stringify({ destinationId }),
        },
      ),
    );

    return {
      previousFolder: request.sourceFolder,
      targetFolder: request.targetFolder,
      newUid: null,
      providerMessageId: moved.id,
    };
  }
}
