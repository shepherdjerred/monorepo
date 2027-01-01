import { createLogger } from "@shepherdjerred/otel-ts/logger";
import type { z } from "zod";
import { MS_GRAPH_REQUIRED_SCOPES } from "./ms-graph-auth.ts";
import {
  GraphDeltaResponseSchema,
  GraphFolderListSchema,
  GraphFolderSchema,
  GraphMoveResponseSchema,
  JUNK_FALLBACK_STATUSES,
  WELL_KNOWN_GRAPH_FOLDERS,
  parseJunkResponseId,
  stableGraphUid,
  type GraphDeltaMessageSchema,
} from "./ms-graph-helpers.ts";
import { sleepAbortable } from "./poll-loop.ts";
import type {
  AccountConnectionConfig,
  FetchDeltaResult,
  FolderInfo,
  FolderSyncCursor,
  IdleEvent,
  IdleHandle,
  MailboxTransport,
  MarkAsSpamRequest,
  MoveMessageRequest,
  MoveMessageResult,
  RawTransportMessage,
} from "./types.ts";

const logger = createLogger({ service: "mailbox", module: "ms-graph" });
const MAX_GRAPH_DELTA_PAGES = 20;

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

/** Swappable Microsoft Graph adapter for Outlook/Live and M365 (read + move-only). */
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

  private async requestJsonUrl<T>(
    account: AccountConnectionConfig,
    url: string,
    schema: z.ZodType<T>,
    init?: RequestInit,
  ): Promise<T> {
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
    return schema.parse(await response.json());
  }

  private async requestJson<T>(
    account: AccountConnectionConfig,
    path: string,
    schema: z.ZodType<T>,
    init?: RequestInit,
  ): Promise<T> {
    return this.requestJsonUrl(account, `${this.baseUrl}${path}`, schema, init);
  }

  private async resolveFolderId(
    account: AccountConnectionConfig,
    folderPath: string,
  ): Promise<string | undefined> {
    const parsed = await this.requestJson(
      account,
      "/me/mailFolders?$top=100",
      GraphFolderListSchema,
    );
    const normalized = folderPath.trim().toLowerCase();
    const match = parsed.value.find(
      (folder) =>
        folder.displayName.trim().toLowerCase() === normalized ||
        folder.id.toLowerCase() === normalized,
    );
    if (match !== undefined) {
      return match.id;
    }
    if (WELL_KNOWN_GRAPH_FOLDERS.has(normalized)) {
      return normalized;
    }
    return undefined;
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
    const parsed = await this.requestJson(
      account,
      "/me/mailFolders?$top=100",
      GraphFolderListSchema,
    );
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
      const parsed: z.infer<typeof GraphDeltaResponseSchema> =
        await this.requestJsonUrl(account, nextUrl, GraphDeltaResponseSchema);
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
    const pollTask = (async () => {
      try {
        while (await this.sleep(this.pollIntervalMs, abortController.signal)) {
          await onEvent({ folderPath, reason: "poll" });
        }
      } catch (error) {
        logger.warn("ms_graph_poll_loop_failed", { folderPath, error });
      }
    })();

    return Promise.resolve({
      getMode: () => "short_poll" as const,
      stop: async () => {
        abortController.abort();
        await pollTask;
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
    await this.requestJson(account, "/me/mailFolders", GraphFolderSchema, {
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
      const created = await this.requestJson(
        account,
        "/me/mailFolders",
        GraphFolderSchema,
        {
          method: "POST",
          body: JSON.stringify({ displayName: request.targetFolder }),
        },
      );
      destinationId = created.id;
    }

    const moved = await this.requestJson(
      account,
      `/me/messages/${encodeURIComponent(request.providerMessageId)}/move`,
      GraphMoveResponseSchema,
      {
        method: "POST",
        body: JSON.stringify({ destinationId }),
      },
    );

    return {
      previousFolder: request.sourceFolder,
      targetFolder: request.targetFolder,
      newUid: null,
      providerMessageId: moved.id,
    };
  }

  async markAsSpam(
    account: AccountConnectionConfig,
    request: MarkAsSpamRequest,
  ): Promise<MoveMessageResult> {
    if (request.providerMessageId === undefined) {
      throw new Error(
        "MicrosoftGraphTransport.markAsSpam requires providerMessageId",
      );
    }
    const targetFolder = request.targetFolder ?? "Junk Email";
    const url = `${this.baseUrl}/me/messages/${encodeURIComponent(request.providerMessageId)}/markAsJunk`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${requireOAuthToken(account)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ moveToJunk: true }),
    });
    if (response.ok) {
      const id = await parseJunkResponseId(response, request.providerMessageId);
      return {
        previousFolder: request.sourceFolder,
        targetFolder,
        newUid: null,
        providerMessageId: id,
      };
    }
    if (JUNK_FALLBACK_STATUSES.has(response.status)) {
      const moved = await this.moveMessage(account, {
        ...request,
        targetFolder: "junkemail",
      });
      return { ...moved, targetFolder };
    }
    throw new Error(
      `Microsoft Graph POST ${url} failed with ${String(response.status)}`,
    );
  }
}
