import type { IrisDaemonConfig } from "#src/config/paths.ts";

type KvmWsData = {
  readonly upstreamUrl: string;
  readonly cookie: string | null;
  readonly protocols: string | null;
  upstream: WebSocket | null;
  pending: (string | Uint8Array)[];
};

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "strict-transport-security",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
]);

function isOperatorAuthorized(
  request: Request,
  operatorLogins: readonly string[],
): boolean {
  if (operatorLogins.length === 0) return true;
  const login = request.headers
    .get("Tailscale-User-Login")
    ?.trim()
    .toLowerCase();
  return login !== undefined && operatorLogins.includes(login);
}

function resolveIrisOrigin(config: IrisDaemonConfig): string | null {
  if (config.kvmEmbedUrl === "") return null;
  try {
    const parsed = new URL(config.kvmEmbedUrl);
    return `${parsed.protocol}//${parsed.hostname}:${String(config.port)}`;
  } catch {
    return null;
  }
}

function buildFrameAncestorsHeader(config: IrisDaemonConfig): string {
  const irisOrigin = resolveIrisOrigin(config);
  return irisOrigin === null
    ? "frame-ancestors 'self'"
    : `frame-ancestors 'self' ${irisOrigin}`;
}

function injectEmbedFocusShim(html: string, irisOrigin: string): string {
  const originLiteral = JSON.stringify(irisOrigin);
  // NanoKVM calls preventDefault() on #screen mousedown, which blocks browsers
  // from transferring keyboard focus into a cross-origin iframe from a parent dialog.
  const shim = `<script>(function(){var f=function(){if(!document.hasFocus()){window.focus();try{window.parent.postMessage({type:"iris-kvm-focus"},${originLiteral});}catch{}}};window.addEventListener("pointerdown",f,true);window.addEventListener("mousedown",f,true);})();</script>`;
  if (html.includes("</head>"))
    return html.replace("</head>", `${shim}</head>`);
  if (html.includes("</body>"))
    return html.replace("</body>", `${shim}</body>`);
  return `${html}${shim}`;
}

async function buildDownstreamBody(
  request: Request,
  upstream: Response,
  headers: Headers,
  config: IrisDaemonConfig,
): Promise<ReadableStream<Uint8Array> | string | null> {
  if (upstream.status === 204 || upstream.status === 304) return null;
  const irisOrigin = resolveIrisOrigin(config);
  const contentType = headers.get("content-type")?.toLowerCase() ?? "";
  if (
    irisOrigin !== null &&
    request.method === "GET" &&
    upstream.status === 200 &&
    contentType.includes("text/html")
  ) {
    return injectEmbedFocusShim(await upstream.text(), irisOrigin);
  }
  return upstream.body;
}

function buildUpstreamRequestHeaders(request: Request, target: URL): Headers {
  const out = new Headers();
  for (const [key, value] of request.headers.entries()) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower.startsWith("tailscale-")) {
      continue;
    }
    if (lower === "origin") {
      out.set("origin", target.origin);
      continue;
    }
    if (lower === "referer") {
      out.set("referer", `${target.origin}/`);
      continue;
    }
    out.set(key, value);
  }
  out.set("host", target.host);
  return out;
}

function buildDownstreamResponseHeaders(
  upstream: Response,
  targetBase: URL,
  config: IrisDaemonConfig,
): Headers {
  const headers = new Headers();
  for (const [key, value] of upstream.headers.entries()) {
    const lower = key.toLowerCase();
    if (lower === "set-cookie" || STRIPPED_RESPONSE_HEADERS.has(lower)) {
      continue;
    }
    if (lower === "location" && value.startsWith(targetBase.origin)) {
      headers.set("location", value.slice(targetBase.origin.length) || "/");
      continue;
    }
    headers.append(key, value);
  }
  for (const cookie of upstream.headers.getSetCookie()) {
    headers.append("set-cookie", cookie.replaceAll(/;\s*domain=[^;]*/gi, ""));
  }
  headers.set("Content-Security-Policy", buildFrameAncestorsHeader(config));
  return headers;
}

export async function proxyKvmHttpRequest(
  request: Request,
  config: IrisDaemonConfig,
): Promise<Response> {
  if (!isOperatorAuthorized(request, config.operatorLogins)) {
    return Response.json(
      { error: "Forbidden: Tailscale operator login required" },
      { status: 403 },
    );
  }

  const targetBase = new URL(config.kvmTargetUrl);
  const incoming = new URL(request.url);
  const upstreamUrl = new URL(
    `${incoming.pathname}${incoming.search}`,
    targetBase,
  );
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl.toString(), {
      method: request.method,
      headers: buildUpstreamRequestHeaders(request, targetBase),
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
      tls: { rejectUnauthorized: false },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json(
      { error: `Failed to reach NanoKVM Pro upstream: ${message}` },
      { status: 502 },
    );
  }

  const headers = buildDownstreamResponseHeaders(upstream, targetBase, config);
  const responseBody = await buildDownstreamBody(
    request,
    upstream,
    headers,
    config,
  );

  return new Response(responseBody, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

function connectUpstreamWebSocket(
  clientWs: Bun.ServerWebSocket<KvmWsData>,
  targetOrigin: string,
): void {
  const wsHeaders: Record<string, string> = { Origin: targetOrigin };
  if (clientWs.data.cookie !== null) {
    wsHeaders["Cookie"] = clientWs.data.cookie;
  }
  const protocols =
    clientWs.data.protocols === null
      ? undefined
      : clientWs.data.protocols
          .split(",")
          .map((p) => p.trim())
          .filter((p) => p !== "");

  const upstream = new WebSocket(clientWs.data.upstreamUrl, {
    ...(protocols === undefined || protocols.length === 0 ? {} : { protocols }),
    headers: wsHeaders,
    tls: { rejectUnauthorized: false },
  });
  upstream.binaryType = "arraybuffer";
  clientWs.data.upstream = upstream;

  upstream.addEventListener("open", () => {
    for (const queued of clientWs.data.pending.splice(0)) {
      upstream.send(queued);
    }
  });
  upstream.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      clientWs.send(event.data);
    } else if (event.data instanceof ArrayBuffer) {
      clientWs.send(new Uint8Array(event.data));
    }
  });
  upstream.addEventListener("close", (event) => {
    const code =
      event.code === 1000 || (event.code >= 3000 && event.code <= 4999)
        ? event.code
        : 1000;
    clientWs.close(code, event.reason);
  });
  upstream.addEventListener("error", () => {
    clientWs.close(1011, "Upstream KVM WebSocket error");
  });
}

export function startKvmProxyServer(
  config: IrisDaemonConfig,
): Bun.Server<KvmWsData> | null {
  if (config.kvmTargetUrl === "") return null;
  const targetBase = new URL(config.kvmTargetUrl);
  const wsScheme = targetBase.protocol === "https:" ? "wss:" : "ws:";

  return Bun.serve<KvmWsData>({
    hostname: config.host,
    port: config.kvmProxyPort,
    idleTimeout: 0,
    fetch(request, server) {
      if (!isOperatorAuthorized(request, config.operatorLogins)) {
        return Response.json(
          { error: "Forbidden: Tailscale operator login required" },
          { status: 403 },
        );
      }
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const incoming = new URL(request.url);
        const upstreamUrl = `${wsScheme}//${targetBase.host}${incoming.pathname}${incoming.search}`;
        const upgraded = server.upgrade(request, {
          data: {
            upstreamUrl,
            cookie: request.headers.get("cookie"),
            protocols: request.headers.get("sec-websocket-protocol"),
            upstream: null,
            pending: [],
          },
        });
        if (upgraded) return;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      return proxyKvmHttpRequest(request, config);
    },
    websocket: {
      open(ws) {
        connectUpstreamWebSocket(ws, targetBase.origin);
      },
      message(ws, message) {
        const payload =
          typeof message === "string" ? message : new Uint8Array(message);
        const upstream = ws.data.upstream;
        if (upstream !== null && upstream.readyState === WebSocket.OPEN) {
          upstream.send(payload);
        } else {
          ws.data.pending.push(payload);
        }
      },
      close(ws) {
        ws.data.upstream?.close();
        ws.data.upstream = null;
      },
    },
  });
}
