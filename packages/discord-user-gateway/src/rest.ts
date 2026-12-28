import { DISCORD_API_BASE_URL, type GatewayFetchLike } from "./protocol.ts";

export class DiscordRestError extends Error {
  readonly status: number;
  readonly responseBody: string;

  constructor(params: {
    readonly message: string;
    readonly status: number;
    readonly responseBody: string;
  }) {
    super(params.message);
    this.name = "DiscordRestError";
    this.status = params.status;
    this.responseBody = params.responseBody;
  }
}

export type PostStreamPreviewParams = {
  readonly token: string;
  readonly streamKey: string;
  readonly thumbnailDataUrl: string;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
};

/**
 * Upload a Go-Live stream preview thumbnail to Discord's REST v9 endpoint:
 * `POST /api/v9/streams/{streamKey}/preview`.
 */
export async function postStreamPreview(
  params: PostStreamPreviewParams,
): Promise<void> {
  const baseUrl = (params.apiBaseUrl ?? DISCORD_API_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const url = `${baseUrl}/streams/${encodeURIComponent(params.streamKey)}/preview`;
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));

  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      Authorization: params.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      thumbnail: params.thumbnailDataUrl,
    }),
  });

  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");
    throw new DiscordRestError({
      message: `Discord stream preview upload failed with HTTP ${String(response.status)}`,
      status: response.status,
      responseBody,
    });
  }
}
