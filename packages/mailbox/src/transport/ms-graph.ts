import { z } from "zod";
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

/**
 * Microsoft Graph OAuth scopes requested upfront so Outlook/Live/M365 accounts
 * can both read mail and move messages without re-consent if consumer IMAP tightens.
 */
export const MS_GRAPH_REQUIRED_SCOPES = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "offline_access",
] as const;

const MS_GRAPH_TOKEN_URL =
  "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const MS_GRAPH_TOKEN_SCOPE =
  "https://graph.microsoft.com/Mail.ReadWrite offline_access User.Read";
const MS_GRAPH_EXPIRY_BUFFER_MS = 60_000;

const MsGraphTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});

export type MsGraphTokenRefresherOptions = {
  readonly clientId: string;
  readonly refreshToken: string;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly tokenUrl?: string | undefined;
  readonly now?: (() => number) | undefined;
};

export type MsGraphTokenRefresher = {
  readonly getAccessToken: () => Promise<string>;
};

export function createMsGraphTokenRefresher(
  options: MsGraphTokenRefresherOptions,
): MsGraphTokenRefresher {
  const fetchImpl = options.fetchImpl ?? fetch;
  const tokenUrl = options.tokenUrl ?? MS_GRAPH_TOKEN_URL;
  const now = options.now ?? (() => Date.now());

  let currentRefreshToken = options.refreshToken;
  let cachedAccessToken: string | undefined;
  let expiresAtMs = 0;

  return {
    getAccessToken: async () => {
      if (
        cachedAccessToken !== undefined &&
        now() < expiresAtMs - MS_GRAPH_EXPIRY_BUFFER_MS
      ) {
        return cachedAccessToken;
      }

      const body = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: options.clientId,
        refresh_token: currentRefreshToken,
        scope: MS_GRAPH_TOKEN_SCOPE,
      });

      const response = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      if (!response.ok) {
        throw new Error(
          `Microsoft Graph OAuth token refresh failed with status ${String(response.status)}`,
        );
      }

      const parsed = MsGraphTokenResponseSchema.parse(await response.json());
      cachedAccessToken = parsed.access_token;
      expiresAtMs = now() + parsed.expires_in * 1000;
      if (parsed.refresh_token !== undefined) {
        currentRefreshToken = parsed.refresh_token;
      }
      return cachedAccessToken;
    },
  };
}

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
});

const GraphDeltaResponseSchema = z.object({
  value: z.array(GraphDeltaMessageSchema),
});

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

  private async requestJson(
    account: AccountConnectionConfig,
    path: string,
    init?: RequestInit,
  ): Promise<unknown> {
    const token = requireOAuthToken(account);
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (!response.ok) {
      throw new Error(
        `Microsoft Graph ${init?.method ?? "GET"} ${path} failed with ${String(response.status)}`,
      );
    }
    return response.json();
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

  async fetchDelta(
    account: AccountConnectionConfig,
    cursor: FolderSyncCursor,
  ): Promise<FetchDeltaResult> {
    const token = requireOAuthToken(account);
    const folderId =
      (await this.resolveFolderId(account, cursor.folderPath)) ??
      encodeURIComponent(cursor.folderPath);

    const rawDelta = await this.requestJson(
      account,
      `/me/mailFolders/${encodeURIComponent(folderId)}/messages/delta?$select=id,receivedDateTime`,
    );
    const parsed = GraphDeltaResponseSchema.parse(rawDelta);

    const messages: RawTransportMessage[] = [];
    let nextUid = cursor.lastSeenUid;

    for (const item of parsed.value) {
      const mimeResponse = await this.fetchImpl(
        `${this.baseUrl}/me/messages/${encodeURIComponent(item.id)}/$value`,
        {
          headers: { authorization: `Bearer ${token}` },
        },
      );
      if (!mimeResponse.ok) {
        throw new Error(
          `Microsoft Graph MIME fetch for ${item.id} failed with ${String(mimeResponse.status)}`,
        );
      }
      const rawBytes = new Uint8Array(await mimeResponse.arrayBuffer());
      nextUid += 1;
      messages.push({
        uid: nextUid,
        providerMessageId: item.id,
        folderPath: cursor.folderPath,
        rawBytes,
        receivedAt:
          item.receivedDateTime === undefined
            ? undefined
            : new Date(item.receivedDateTime),
      });
    }

    return {
      uidValidityReset: false,
      messages,
      cursor: {
        folderPath: cursor.folderPath,
        uidValidity: cursor.uidValidity,
        highestModSeq: cursor.highestModSeq,
        lastSeenUid: nextUid,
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
