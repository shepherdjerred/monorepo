import path from "node:path";

function reservePort(): number {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data() {
        /* unused */
      },
    },
  });
  const { port } = listener;
  listener.stop();
  return port;
}

async function isHealthy(
  origin: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/healthz`, { signal });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHealth(
  origins: readonly string[],
  child: Bun.Subprocess,
  signal: AbortSignal,
): Promise<void> {
  let ready = false;
  while (!ready) {
    signal.throwIfAborted();
    if (child.exitCode !== null) {
      throw new Error("hn exited before becoming healthy");
    }
    const results = await Promise.all(
      origins.map((origin) => isHealthy(origin, signal)),
    );
    ready = results.every(Boolean);
    if (!ready) await Bun.sleep(100);
  }
}

async function verifySurfaces(
  publicOrigin: string,
  internalOrigin: string,
  metricsOrigin: string,
  signal: AbortSignal,
): Promise<void> {
  const page = await fetch(`${publicOrigin}/`, { signal });
  const html = await page.text();
  if (!page.ok || !html.includes('<div id="root"></div>')) {
    throw new Error("hn public listener did not serve built HTML shell");
  }
  const asset = /src="([^"]+\.js)"/u.exec(html)?.[1];
  if (asset === undefined) {
    throw new Error("hn HTML shell missing JS bundle script");
  }
  const assetRes = await fetch(new URL(asset, page.url), { signal });
  if (!assetRes.ok) {
    throw new Error("hn JS bundle returned non-200");
  }
  const publicMetrics = await fetch(`${publicOrigin}/metrics`, { signal });
  if (publicMetrics.status !== 404) {
    throw new Error(
      `Expected /metrics on public listener to return 404, got ${String(publicMetrics.status)}`,
    );
  }
  const unauthInternal = await fetch(
    `${internalOrigin}/internal/trpc/snapshot.run`,
    { method: "POST", signal },
  );
  if (unauthInternal.status !== 401) {
    throw new Error(
      `Expected unauthenticated internal RPC to return 401, got ${String(unauthInternal.status)}`,
    );
  }
  const metrics = await fetch(`${metricsOrigin}/metrics`, { signal });
  const metricsText = await metrics.text();
  if (!metrics.ok || !metricsText.includes("orange_http_requests_total")) {
    throw new Error(
      "orange metrics listener missing expected Prometheus metrics",
    );
  }
}

const ports = {
  public: reservePort(),
  internal: reservePort(),
  metrics: reservePort(),
};
const origins = {
  public: `http://127.0.0.1:${String(ports.public)}`,
  internal: `http://127.0.0.1:${String(ports.internal)}`,
  metrics: `http://127.0.0.1:${String(ports.metrics)}`,
};

const inheritedEnv = Object.fromEntries(
  Object.entries(Bun.env).flatMap(([k, v]) =>
    typeof v === "string" ? [[k, v]] : [],
  ),
);

const child = Bun.spawn(
  [process.execPath, path.join(import.meta.dirname, "index.ts")],
  {
    env: {
      ...inheritedEnv,
      ENVIRONMENT: "test",
      FEATURE_FLAGS_MODE: "disabled",
      HOST: "127.0.0.1",
      ORANGE_FIXTURE_MODE: "1",
      ORANGE_INTERNAL_PORT: String(ports.internal),
      ORANGE_METRICS_PORT: String(ports.metrics),
      ORANGE_PUBLIC_ORIGIN: origins.public,
      PORT: String(ports.public),
    },
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  },
);

try {
  const signal = AbortSignal.timeout(30_000);
  await waitForHealth(
    [origins.public, origins.internal, origins.metrics],
    child,
    signal,
  );
  await verifySurfaces(
    origins.public,
    origins.internal,
    origins.metrics,
    signal,
  );
} finally {
  child.kill("SIGTERM");
  await child.exited;
}
