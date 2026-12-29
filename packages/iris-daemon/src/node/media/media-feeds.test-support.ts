export type CapturedCall = {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | null;
};

export function makeRecorder(handler: (call: CapturedCall) => Response) {
  const calls: CapturedCall[] = [];
  const fetchFn = (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const call: CapturedCall = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return { calls, fetchFn };
}

export function trpcOk(data: unknown): Response {
  return Response.json({ result: { data } });
}

export function parseJson(raw: string | null | undefined): unknown {
  return JSON.parse(raw ?? "{}");
}

export function jsonCookie(
  body: unknown,
  status: number,
  cookie: string,
): Response {
  return Response.json(body, { status, headers: { "Set-Cookie": cookie } });
}

export const SAMPLE_FEEDS_SUMMARY = {
  views: { unread: 12, all: 200, starred: 5, autoRead: 30 },
  categories: [{ id: 1, label: "AI", unreadCount: 7, feedCount: 10 }],
  stats: {
    totalFeeds: 25,
    codeFeeds: 20,
    userFeeds: 5,
    failingFeeds: 1,
    lastPolledAt: 1_795_575_700,
  },
};

export const SAMPLE_POLL_SUMMARY = {
  skippedByFlag: false,
  polled: 20,
  notModified: 15,
  updated: 4,
  failed: 1,
  backedOff: 0,
  newEntries: 9,
  autoReadEntries: 2,
  durationMs: 420,
};

export function mediaStubHandler(call: CapturedCall): Response {
  const u = call.url;
  if (u.endsWith("/plex/start")) {
    return jsonCookie(
      {
        id: "l1",
        authorizationUrl: "https://plex.tv/link",
        expiresAt: "2026-12-28T10:00:00Z",
      },
      201,
      "media-login=tok-login; Path=/",
    );
  }
  if (u.endsWith("/plex/poll/l1")) {
    return jsonCookie(
      {
        status: "authenticated",
        user: { displayName: "Jerred" },
        csrfToken: "csrf-xyz",
      },
      200,
      "media-session=sess-abc; Path=/",
    );
  }
  if (u.includes("/catalog/search")) {
    return Response.json({
      results: [
        {
          externalId: 438_631,
          kind: "movie",
          title: "Dune",
          date: "2021-09-15",
          library: {
            mediaId: "m1",
            availability: "available",
            episodes: null,
            requested: false,
          },
        },
      ],
    });
  }
  if (u.includes("/api/v1/library")) {
    return Response.json({
      items: [
        {
          id: "m1",
          title: "Dune",
          kind: "movie",
          year: 2021,
          policy: "keep",
          availability: "available",
          episodes: null,
        },
      ],
    });
  }
  if (u.endsWith("/catalog/adopt")) {
    return Response.json({ id: "media-adopted-99" }, { status: 201 });
  }
  if (u.endsWith("/api/v1/requests")) {
    return Response.json(
      { requestId: "req-7", status: "queued" },
      { status: 202 },
    );
  }
  return Response.json([]);
}
