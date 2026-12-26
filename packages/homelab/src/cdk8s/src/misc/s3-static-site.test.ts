import { describe, expect, it, test } from "vitest";
import { App, Chart } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { generateCaddyfile, S3StaticSites } from "./s3-static-site.ts";
import { renderHeaderBlock } from "./static-site-headers.ts";
import {
  INDEXNOW_KEY,
  staticSites,
} from "@shepherdjerred/homelab/cdk8s/src/resources/s3-static-sites/sites.ts";

const ProbeSchema = z.object({
  apiVersion: z.literal("monitoring.coreos.com/v1"),
  kind: z.literal("Probe"),
  metadata: z.object({
    name: z.string(),
  }),
  spec: z.object({
    jobName: z.string(),
    module: z.string(),
    targets: z.object({
      staticConfig: z.object({
        labels: z.record(z.string(), z.string()),
        static: z.array(z.string()),
      }),
    }),
  }),
});

function synthesizeStaticSites() {
  const app = new App();
  const chart = new Chart(app, "test", {
    namespace: "s3-static-sites",
  });

  new S3StaticSites(chart, "s3-static-sites", {
    credentialsSecretName: "seaweedfs-s3-credentials",
    s3Endpoint: "https://seaweedfs.sjer.red",
    sites: [
      {
        hostname: "sjer.red",
        bucket: "sjer-red",
        probes: [{ endpoint: "rss", path: "/rss.xml", module: "rss_2xx" }],
      },
    ],
  });

  return app.synthYaml();
}

function parseDocuments(yamlContent: string): unknown[] {
  return yamlContent
    .split(/^---$/m)
    .map((document) => document.trim())
    .filter((document) => document.length > 0)
    .map((document) => parseYaml(document));
}

describe("S3StaticSites probes", () => {
  test("uses an unprivileged listener without changing the Service's port", () => {
    const deployment = parseDocuments(synthesizeStaticSites())
      .map((document) =>
        z
          .object({
            kind: z.literal("Deployment"),
            spec: z.object({
              template: z.object({
                spec: z.object({
                  hostUsers: z.literal(false),
                  containers: z.array(
                    z.object({
                      name: z.string(),
                      ports: z.array(
                        z.object({
                          containerPort: z.number(),
                          name: z.string().optional(),
                        }),
                      ),
                      securityContext: z.object({
                        runAsUser: z.number(),
                        runAsNonRoot: z.boolean(),
                        allowPrivilegeEscalation: z.boolean(),
                        capabilities: z.object({
                          drop: z.array(z.string()),
                        }),
                      }),
                    }),
                  ),
                }),
              }),
            }),
          })
          .safeParse(document),
      )
      .find((result) => result.success);
    expect(deployment?.success).toBe(true);
    if (!deployment?.success) throw new Error("static-site Deployment missing");
    const container = deployment.data.spec.template.spec.containers.find(
      (candidate) => candidate.name === "caddy",
    );
    expect(container?.ports).toEqual([
      { containerPort: 8080 },
      { containerPort: 9180, name: "metrics" },
    ]);
    expect(container?.securityContext).toEqual({
      runAsUser: 1000,
      runAsNonRoot: true,
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
    });

    const docs = parseDocuments(synthesizeStaticSites());
    const service = docs
      .map((document) =>
        z
          .object({
            kind: z.literal("Service"),
            metadata: z.object({
              labels: z.record(z.string(), z.string()).optional(),
            }),
            spec: z.object({
              ports: z.array(
                z.object({
                  name: z.string(),
                  port: z.number(),
                  targetPort: z.number(),
                }),
              ),
            }),
          })
          .safeParse(document),
      )
      .find((result) => result.success);
    expect(service?.success).toBe(true);
    if (!service?.success) throw new Error("static-site Service missing");
    expect(service.data.metadata.labels).toEqual({ app: "s3-static-sites" });
    expect(service.data.spec.ports).toEqual([
      { name: "http", port: 80, targetPort: 8080 },
      { name: "metrics", port: 9180, targetPort: 9180 },
    ]);

    const serviceMonitor = docs
      .map((document) =>
        z
          .object({
            kind: z.literal("ServiceMonitor"),
            metadata: z.object({
              name: z.string(),
              namespace: z.string(),
              labels: z.object({ release: z.literal("prometheus") }),
            }),
            spec: z.object({
              selector: z.object({
                matchLabels: z.record(z.string(), z.string()),
              }),
              endpoints: z.array(
                z.object({ port: z.string(), path: z.string() }),
              ),
            }),
          })
          .safeParse(document),
      )
      .find((result) => result.success);
    expect(serviceMonitor?.data).toEqual({
      kind: "ServiceMonitor",
      metadata: {
        name: "s3-static-sites-service-monitor",
        namespace: "s3-static-sites",
        labels: { release: "prometheus" },
      },
      spec: {
        selector: { matchLabels: { app: "s3-static-sites" } },
        endpoints: [{ port: "metrics", path: "/metrics" }],
      },
    });
  });

  test("generates an RSS-aware probe for sjer.red/rss.xml", () => {
    const probes = parseDocuments(synthesizeStaticSites())
      .map((document) => ProbeSchema.safeParse(document))
      .filter((result) => result.success)
      .map((result) => result.data);

    const rssProbe = probes.find(
      (probe) => probe.metadata.name === "static-site-sjer-red-rss",
    );

    expect(rssProbe).toBeDefined();
    expect(rssProbe?.spec.jobName).toBe("static-site-sjer.red-rss");
    expect(rssProbe?.spec.module).toBe("rss_2xx");
    expect(rssProbe?.spec.targets.staticConfig.static).toEqual([
      "https://sjer.red/rss.xml",
    ]);
    expect(rssProbe?.spec.targets.staticConfig.labels).toEqual({
      endpoint: "rss",
      path: "/rss.xml",
      site: "sjer.red",
    });
  });

  test("throws when two probes share an endpoint name", () => {
    expect(() =>
      synthesizeWithProbes([
        { endpoint: "feed", path: "/rss.xml", module: "rss_2xx" },
        { endpoint: "feed", path: "/atom.xml", module: "rss_2xx" },
      ]),
    ).toThrow(/Duplicate probe endpoint 'feed'/);
  });

  test("throws when a user-provided probe reuses the reserved 'root' endpoint", () => {
    expect(() =>
      synthesizeWithProbes([{ endpoint: "root", path: "/sitemap.xml" }]),
    ).toThrow(/Duplicate probe endpoint 'root'/);
  });
});

function synthesizeWithProbes(
  probes: { endpoint: string; path: `/${string}`; module?: string }[],
) {
  const app = new App();
  const chart = new Chart(app, "test", { namespace: "s3-static-sites" });
  new S3StaticSites(chart, "s3-static-sites", {
    credentialsSecretName: "seaweedfs-s3-credentials",
    s3Endpoint: "https://seaweedfs.sjer.red",
    sites: [
      {
        hostname: "sjer.red",
        bucket: "sjer-red",
        probes,
      },
    ],
  });
  app.synthYaml();
}

const baseProps = {
  sites: [
    { hostname: "example.test", bucket: "example" },
    { hostname: "two.example.test", bucket: "second" },
  ],
  s3Endpoint: "https://s3.example.test",
};

describe("generateCaddyfile", () => {
  const out = generateCaddyfile(baseProps);

  it("emits a global block with s3proxy ordering, metrics, and no auto_https", () => {
    expect(out).toContain("order s3proxy last");
    expect(out).toContain("auto_https off");
    expect(out).toContain("http_port 8080");
    expect(out).toContain(":9180 {\n\tmetrics /metrics\n}");
  });

  it("emits a per-site block for every configured site", () => {
    expect(out).toContain("http://example.test {");
    expect(out).toContain("http://two.example.test {");
  });

  it("redirects directory-style paths to include a trailing slash", () => {
    expect(out).toContain("@noTrailingSlash path_regexp ^/[^.]*[^/]$");
    expect(out).toContain("redir @noTrailingSlash {uri}/ 301");
  });

  it("configures s3proxy with bucket, endpoint, region, index, and 404 page", () => {
    expect(out).toContain("bucket example");
    expect(out).toContain("bucket second");
    expect(out).toContain("index index.html");
    expect(out).toContain("errors 404 404.html");
    expect(out).toContain("endpoint {$S3_ENDPOINT:https://s3.example.test}");
    expect(out).toContain("region {$S3_REGION:us-east-1}");
    expect(out).toContain("force_path_style");
  });

  it("does NOT strip conditional headers (relies on caddy-s3-proxy fork that handles 304 natively)", () => {
    // These were workarounds for lindenlab/caddy-s3-proxy#63 — removed once
    // the in-repo fork (`packages/homelab/images/caddy-s3proxy/plugin/`)
    // supported HEAD natively and surfaced 304s from index lookups.
    // Keeping them would force RSS readers and browsers to re-download the
    // full body on every poll instead of getting a cheap 304.
    expect(out).not.toContain("request_header -If-Modified-Since");
    expect(out).not.toContain("request_header -If-None-Match");
  });

  it("honors a per-site indexFile override", () => {
    const custom = generateCaddyfile({
      sites: [
        { hostname: "custom.test", bucket: "custom", indexFile: "main.html" },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(custom).toContain("index main.html");
    expect(custom).not.toContain("index index.html");
  });

  it("honors a per-site notFoundPage override", () => {
    const custom = generateCaddyfile({
      sites: [
        {
          hostname: "custom.test",
          bucket: "custom",
          notFoundPage: "missing.html",
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(custom).toContain("errors 404 missing.html");
    expect(custom).not.toContain("errors 404 404.html");
  });

  it("uses the explicit s3Region when provided", () => {
    const custom = generateCaddyfile({
      ...baseProps,
      s3Region: "us-west-2",
    });
    expect(custom).toContain("region {$S3_REGION:us-west-2}");
    expect(custom).not.toContain("region {$S3_REGION:us-east-1}");
  });

  it("accepts pre-scheme hostnames without re-prefixing", () => {
    const custom = generateCaddyfile({
      sites: [{ hostname: "https://secure.test", bucket: "secure" }],
      s3Endpoint: "https://s3.example.test",
    });
    expect(custom).toContain("https://secure.test {");
    expect(custom).not.toContain("http://https://secure.test");
  });

  describe("spaFallbacks", () => {
    it("rewrites SPA document paths before s3proxy while retaining 404s for missing assets", () => {
      const caddyfile = generateCaddyfile({
        sites: [
          {
            hostname: "spa.test",
            bucket: "spa",
            spaFallbacks: [
              { pathPrefix: "/app/*", fallbackPath: "/app/index.html" },
            ],
          },
        ],
        s3Endpoint: "https://s3.example.test",
      });
      expect(caddyfile).toContain("handle /app/* {");
      expect(caddyfile).toContain(String.raw`not path_regexp \.[^/]+$`);
      expect(caddyfile).toContain("rewrite @spaDocument /app/index.html");
      expect(
        caddyfile.indexOf("rewrite @spaDocument /app/index.html"),
      ).toBeLessThan(caddyfile.indexOf("errors 404 /app/index.html"));
      // The error page still covers missing assets without changing their status.
      expect(caddyfile).toContain("errors 404 /app/index.html");
      // Fall-through site-wide s3proxy keeps default 404 page
      expect(caddyfile).toContain("errors 404 404.html");
    });

    it("renders /app/* spa fallback BEFORE the catch-all handle", () => {
      const caddyfile = generateCaddyfile({
        sites: [
          {
            hostname: "spa.test",
            bucket: "spa",
            spaFallbacks: [
              { pathPrefix: "/app/*", fallbackPath: "/app/index.html" },
            ],
          },
        ],
        s3Endpoint: "https://s3.example.test",
      });
      const spaIdx = caddyfile.indexOf("handle /app/*");
      const fallthroughIdx = caddyfile.indexOf("\thandle {");
      expect(spaIdx).toBeGreaterThan(-1);
      expect(fallthroughIdx).toBeGreaterThan(-1);
      expect(spaIdx).toBeLessThan(fallthroughIdx);
    });

    it("applies route-specific headers without restoring deleted defaults", () => {
      const caddyfile = generateCaddyfile({
        sites: [
          {
            hostname: "spa.test",
            bucket: "spa",
            spaFallbacks: [
              {
                pathPrefix: "/activity/*",
                fallbackPath: "/activity/index.html",
                responseHeaders: {
                  "Content-Security-Policy":
                    "frame-ancestors https://discord.com",
                  "X-Frame-Options": null,
                },
              },
            ],
          },
        ],
        s3Endpoint: "https://s3.example.test",
      });
      const activity = caddyfile.slice(
        caddyfile.indexOf("handle /activity/*"),
        caddyfile.indexOf("\n\t}", caddyfile.indexOf("handle /activity/*")),
      );
      expect(activity).toContain("-X-Frame-Options");
      expect(activity).toContain(
        `Content-Security-Policy "frame-ancestors https://discord.com"`,
      );
      expect(activity).not.toContain(`X-Frame-Options "DENY"`);
    });
  });
});

describe("generateCaddyfile reverseProxies", () => {
  it("emits a handle block per reverse-proxy entry", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            { path: "/trpc*", upstream: "backend.app.svc:3000" },
            { path: "/api/*", upstream: "backend.app.svc:3000" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).toContain("handle /trpc* {");
    expect(caddyfile).toContain("handle /api/* {");
    expect(caddyfile).toContain("reverse_proxy backend.app.svc:3000");
  });

  it("includes lb_policy + lb_try_duration so backend rollouts don't 502", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            { path: "/api/*", upstream: "backend.app.svc:3000" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).toContain("lb_policy round_robin");
    expect(caddyfile).toContain("lb_try_duration 5s");
  });

  it("emits a rewrite directive when rewriteTo is set", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            {
              path: "/api/healthz",
              upstream: "backend.app.svc:3000",
              rewriteTo: "/healthz",
            },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).toContain("handle /api/healthz {");
    expect(caddyfile).toContain("rewrite * /healthz");
  });

  it("emits rewriteTo entries before non-rewriting entries so /api/healthz isn't shadowed by /api/*", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            // Intentionally in the wrong order — generator must reorder
            { path: "/api/*", upstream: "backend.app.svc:3000" },
            {
              path: "/api/healthz",
              upstream: "backend.app.svc:3000",
              rewriteTo: "/healthz",
            },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    const healthzIdx = caddyfile.indexOf("handle /api/healthz");
    const apiIdx = caddyfile.indexOf("handle /api/* {");
    expect(healthzIdx).toBeGreaterThan(-1);
    expect(apiIdx).toBeGreaterThan(-1);
    expect(healthzIdx).toBeLessThan(apiIdx);
  });

  it("keeps the fall-through s3proxy block after handle blocks", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            { path: "/api/*", upstream: "backend.app.svc:3000" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    const handleIdx = caddyfile.indexOf("handle /api/*");
    const s3Idx = caddyfile.indexOf("s3proxy {");
    expect(handleIdx).toBeGreaterThan(-1);
    expect(s3Idx).toBeGreaterThan(handleIdx);
  });

  it("does not emit handle blocks for sites without reverseProxies", () => {
    const caddyfile = generateCaddyfile({
      sites: [{ hostname: "static.test", bucket: "static" }],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).not.toContain("reverse_proxy");
    expect(caddyfile).toContain("s3proxy {");
  });

  it("sorts entries by path length descending — narrow paths without rewriteTo also win", () => {
    // Regression: previously the sort used `rewriteTo !== undefined` as a
    // specificity proxy. A narrow path without rewriteTo would NOT win over
    // a broader prefix. Now sorts by literal path length descending.
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            // Intentionally in the wrong order — generator must reorder
            { path: "/api/*", upstream: "backend.app.svc:3000" },
            // Narrow path WITHOUT rewriteTo — must still come first
            { path: "/api/status", upstream: "backend.app.svc:3000" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    const statusIdx = caddyfile.indexOf("handle /api/status");
    const apiIdx = caddyfile.indexOf("handle /api/* {");
    expect(statusIdx).toBeGreaterThan(-1);
    expect(apiIdx).toBeGreaterThan(-1);
    expect(statusIdx).toBeLessThan(apiIdx);
  });

  it("excludes reverse-proxy and spa-fallback paths from the @noTrailingSlash redirect matcher", () => {
    // Regression: without this exclusion, `redir` fires before any `handle`
    // block (redir has a lower Caddy directive ordinal), 301-ing
    // /api/healthz → /api/healthz/ and bypassing the rewrite-to-/healthz
    // transform on the way to the backend.
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "app.test",
          bucket: "app",
          reverseProxies: [
            {
              path: "/api/healthz",
              upstream: "backend.app.svc:3000",
              rewriteTo: "/healthz",
            },
            { path: "/api/*", upstream: "backend.app.svc:3000" },
          ],
          spaFallbacks: [
            { pathPrefix: "/app/*", fallbackPath: "/app/index.html" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).toContain("@noTrailingSlash {");
    expect(caddyfile).toContain("not path /api/healthz /api/* /app/*");
  });

  it("emits the bare path_regexp matcher when a site has no proxies or fallbacks", () => {
    const caddyfile = generateCaddyfile({
      sites: [{ hostname: "static.test", bucket: "static" }],
      s3Endpoint: "https://s3.example.test",
    });
    expect(caddyfile).toContain("@noTrailingSlash path_regexp ^/[^.]*[^/]$");
    expect(caddyfile).not.toContain("not path");
  });
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      metadata: z.object({
        annotations: z.record(z.string(), z.string()).optional(),
      }),
    }),
  }),
});

function synthAnnotation(
  sites: { hostname: string; bucket: string }[],
): string | undefined {
  const app = new App();
  const chart = new Chart(app, "test", { namespace: "s3-static-sites" });
  new S3StaticSites(chart, "s3-static-sites", {
    credentialsSecretName: "seaweedfs-s3-credentials",
    s3Endpoint: "https://seaweedfs.sjer.red",
    sites,
  });
  const docs = parseDocuments(app.synthYaml());
  for (const doc of docs) {
    const parsed = DeploymentSchema.safeParse(doc);
    if (parsed.success) {
      return parsed.data.spec.template.metadata.annotations?.["caddyfile-hash"];
    }
  }
  return undefined;
}

describe("response headers", () => {
  it("renders defense-in-depth defaults plus -Server in every site block", () => {
    const out = generateCaddyfile({
      sites: [{ hostname: "static.test", bucket: "static" }],
      s3Endpoint: "https://s3.example.test",
    });
    expect(out).toContain(`Strict-Transport-Security "max-age=31536000"`);
    expect(out).toContain(`X-Content-Type-Options "nosniff"`);
    expect(out).toContain(`X-Frame-Options "DENY"`);
    expect(out).toContain(`Referrer-Policy "strict-origin-when-cross-origin"`);
    expect(out).toContain(
      `Permissions-Policy "camera=(), microphone=(), geolocation=(), interest-cohort=()"`,
    );
    expect(out).toContain("-Server");
  });

  it("renders the header block BEFORE the redirect/handle directives", () => {
    const out = generateCaddyfile({
      sites: [{ hostname: "static.test", bucket: "static" }],
      s3Endpoint: "https://s3.example.test",
    });
    const headerIdx = out.indexOf("header {");
    const redirIdx = out.indexOf("redir @noTrailingSlash");
    expect(headerIdx).toBeGreaterThan(-1);
    expect(redirIdx).toBeGreaterThan(headerIdx);
  });

  it("lets a site override a default header value", () => {
    const block = renderHeaderBlock({
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    });
    expect(block).toContain(
      `Strict-Transport-Security "max-age=31536000; includeSubDomains"`,
    );
    expect(block).not.toContain(
      `Strict-Transport-Security "max-age=31536000"\n`,
    );
  });

  it("lets a site add a non-default header (e.g. CSP)", () => {
    const block = renderHeaderBlock({
      "Content-Security-Policy": "default-src 'self'",
    });
    expect(block).toContain(`Content-Security-Policy "default-src 'self'"`);
    // Defaults still present.
    expect(block).toContain(`X-Frame-Options "DENY"`);
  });

  it("lets a site delete a default header by setting it to null", () => {
    const block = renderHeaderBlock({ "X-Frame-Options": null });
    expect(block).toContain("-X-Frame-Options");
    expect(block).not.toContain(`X-Frame-Options "DENY"`);
  });

  it("escapes backslashes and double quotes in header values", () => {
    const block = renderHeaderBlock({
      "X-Test-Header": String.raw`value with "quote" and \backslash`,
    });
    expect(block).toContain(
      String.raw`X-Test-Header "value with \"quote\" and \\backslash"`,
    );
  });
});

describe("static site aliases", () => {
  const site = {
    hostname: "public.ts-mc.net",
    bucket: "landing-pages",
    probes: [{ endpoint: "item", path: "/item/" as const }],
    responseHeaders: { "Content-Security-Policy": "default-src 'self'" },
    aliases: [
      { hostname: "join.ts-mc.net", rootPath: "/item/about/" as const },
      { hostname: "mirror.ts-mc.net" },
    ],
  };
  const caddyfile = generateCaddyfile({
    sites: [site],
    s3Endpoint: "https://seaweedfs.example.test",
  });
  const block = (hostname: string): string => {
    const found = caddyfile
      .split(/^(?=http:\/\/)/m)
      .find((candidate) => candidate.startsWith(`http://${hostname} {`));
    if (found === undefined) throw new Error(`no block for ${hostname}`);
    return found;
  };

  it("serves the site's bucket and headers on every alias", () => {
    for (const hostname of ["join.ts-mc.net", "mirror.ts-mc.net"]) {
      expect(block(hostname)).toContain("bucket landing-pages");
      expect(block(hostname)).toContain(
        `Content-Security-Policy "default-src 'self'"`,
      );
    }
  });

  it("serves an alias's root path at / with a rewrite, never a redirect", () => {
    const join = block("join.ts-mc.net");
    expect(join).toContain("\trewrite / /item/about/\n");
    // The only redirect is the shared trailing-slash rule, which `/` cannot match.
    expect(join.match(/^\tredir /gm)).toEqual(["\tredir "]);
    expect("/").not.toMatch(/^\/[^.]*[^/]$/);
    // The rewrite precedes the bucket lookup that serves it.
    expect(join.indexOf("rewrite / ")).toBeLessThan(join.indexOf("s3proxy {"));
  });

  it("leaves the site and an alias without a root path on the bucket root", () => {
    expect(block("public.ts-mc.net")).not.toContain("rewrite");
    expect(block("mirror.ts-mc.net")).not.toContain("rewrite");
  });

  test("routes each alias through the tunnel and probes its root without following redirects", () => {
    const app = new App();
    const chart = new Chart(app, "test", { namespace: "s3-static-sites" });
    new S3StaticSites(chart, "s3-static-sites", {
      credentialsSecretName: "seaweedfs-s3-credentials",
      s3Endpoint: "https://seaweedfs.sjer.red",
      sites: [site],
    });
    const documents = parseDocuments(app.synthYaml());

    const BindingSchema = z.looseObject({
      kind: z.literal("TunnelBinding"),
      subjects: z.array(
        z.looseObject({ spec: z.looseObject({ fqdn: z.string() }) }),
      ),
    });
    const bound = documents
      .map((document) => BindingSchema.safeParse(document))
      .filter((result) => result.success)
      .flatMap((result) =>
        result.data.subjects.map((subject) => subject.spec.fqdn),
      );
    expect(bound.toSorted()).toEqual([
      "join.ts-mc.net",
      "mirror.ts-mc.net",
      "public.ts-mc.net",
    ]);

    const probes = documents
      .map((document) => ProbeSchema.safeParse(document))
      .filter((result) => result.success)
      .map((result) => result.data);
    expect(probes.map((probe) => probe.metadata.name).toSorted()).toEqual([
      "static-site-join-ts-mc-net",
      "static-site-mirror-ts-mc-net",
      "static-site-public-ts-mc-net",
      "static-site-public-ts-mc-net-item",
    ]);
    const join = probes.find(
      (probe) => probe.metadata.name === "static-site-join-ts-mc-net",
    );
    expect(join?.spec).toMatchObject({
      jobName: "static-site-join.ts-mc.net",
      module: "http_200_no_redirect",
      targets: {
        staticConfig: {
          static: ["https://join.ts-mc.net"],
          labels: { endpoint: "root", path: "/", site: "join.ts-mc.net" },
        },
      },
    });
  });
});

describe("S3StaticSites pod-template hash annotation", () => {
  test("renders a caddyfile-hash annotation on the pod template", () => {
    const hash = synthAnnotation([{ hostname: "a.test", bucket: "a" }]);
    expect(hash).toBeDefined();
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
  });

  test("hash changes when the site list changes (forces pod rollout)", () => {
    const a = synthAnnotation([{ hostname: "a.test", bucket: "a" }]);
    const b = synthAnnotation([{ hostname: "b.test", bucket: "b" }]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });
});

describe("crawl controls and IndexNow key", () => {
  const key = "test-indexnow-key-1234";

  it("emits X-Robots-Tag and /robots.txt before proxies, SPA fallbacks, and s3proxy when disallowCrawlers is true", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "beta.example.test",
          bucket: "beta",
          disallowCrawlers: true,
          reverseProxies: [{ path: "/api/*", upstream: "backend.svc:3000" }],
          spaFallbacks: [
            { pathPrefix: "/app/*", fallbackPath: "/app/index.html" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
      indexNowKey: key,
    });

    expect(caddyfile).toContain(`X-Robots-Tag "noindex, nofollow"`);
    expect(caddyfile).toContain(
      `\thandle /robots.txt {\n\t\theader Content-Type "text/plain; charset=utf-8"\n\t\trespond \`User-agent: *\nDisallow: /\n\` 200\n\t}`,
    );
    expect(caddyfile).not.toContain(`handle /${key}.txt`);

    const robotsIdx = caddyfile.indexOf("handle /robots.txt");
    const proxyIdx = caddyfile.indexOf("handle /api/*");
    const spaIdx = caddyfile.indexOf("handle /app/*");
    const catchAllIdx = caddyfile.indexOf("\thandle {");
    expect(robotsIdx).toBeGreaterThan(-1);
    expect(robotsIdx).toBeLessThan(proxyIdx);
    expect(proxyIdx).toBeLessThan(spaIdx);
    expect(spaIdx).toBeLessThan(catchAllIdx);
  });

  it("preserves an explicit X-Robots-Tag override when disallowCrawlers is true", () => {
    const overridden = generateCaddyfile({
      sites: [
        {
          hostname: "custom.example.test",
          bucket: "custom",
          disallowCrawlers: true,
          responseHeaders: { "X-Robots-Tag": "noindex" },
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(overridden).toContain(`X-Robots-Tag "noindex"`);
    expect(overridden).not.toContain(`X-Robots-Tag "noindex, nofollow"`);

    const deleted = generateCaddyfile({
      sites: [
        {
          hostname: "deleted.example.test",
          bucket: "deleted",
          disallowCrawlers: true,
          responseHeaders: { "X-Robots-Tag": null },
        },
      ],
      s3Endpoint: "https://s3.example.test",
    });
    expect(deleted).toContain("-X-Robots-Tag");
    expect(deleted).not.toContain(`X-Robots-Tag "noindex, nofollow"`);
  });

  it("emits /<indexNowKey>.txt before proxies, SPA fallbacks, and s3proxy on indexable sites", () => {
    const caddyfile = generateCaddyfile({
      sites: [
        {
          hostname: "public.example.test",
          bucket: "public",
          aliases: [{ hostname: "alias.example.test" }],
          reverseProxies: [{ path: "/api/*", upstream: "backend.svc:3000" }],
          spaFallbacks: [
            { pathPrefix: "/app/*", fallbackPath: "/app/index.html" },
          ],
        },
      ],
      s3Endpoint: "https://s3.example.test",
      indexNowKey: key,
    });

    expect(caddyfile).not.toContain("X-Robots-Tag");
    expect(caddyfile).not.toContain("handle /robots.txt");
    const expectedBlock = `\thandle /${key}.txt {\n\t\theader Content-Type "text/plain; charset=utf-8"\n\t\trespond "${key}" 200\n\t}`;
    expect(caddyfile).toContain(expectedBlock);

    // Emitted on both primary host and alias.
    const matches = caddyfile.match(new RegExp(`handle /${key}\\.txt`, "g"));
    expect(matches).toHaveLength(2);

    const keyIdx = caddyfile.indexOf(`handle /${key}.txt`);
    const proxyIdx = caddyfile.indexOf("handle /api/*");
    const spaIdx = caddyfile.indexOf("handle /app/*");
    const catchAllIdx = caddyfile.indexOf("\thandle {");
    expect(keyIdx).toBeGreaterThan(-1);
    expect(keyIdx).toBeLessThan(proxyIdx);
    expect(proxyIdx).toBeLessThan(spaIdx);
    expect(spaIdx).toBeLessThan(catchAllIdx);
  });

  it("omits the IndexNow route when indexNowKey is omitted or empty", () => {
    for (const indexNowKey of [undefined, ""]) {
      const caddyfile = generateCaddyfile({
        sites: [{ hostname: "public.example.test", bucket: "public" }],
        s3Endpoint: "https://s3.example.test",
        ...(indexNowKey === undefined ? {} : { indexNowKey }),
      });
      expect(caddyfile).not.toContain(".txt {");
    }
  });

  it("rejects an invalid indexNowKey", () => {
    expect(() =>
      generateCaddyfile({
        sites: [{ hostname: "public.example.test", bucket: "public" }],
        s3Endpoint: "https://s3.example.test",
        indexNowKey: "../bad key",
      }),
    ).toThrow(/Invalid indexNowKey/);
  });
});

describe("production static-site crawl controls, IndexNow, and CSPs", () => {
  test("allows the Scout Storybook catalog to report browser errors", () => {
    const site = staticSites.find(
      (entry) => entry.hostname === "design.scout-for-lol.com",
    );
    const csp = site?.responseHeaders?.["Content-Security-Policy"];
    const connect = csp
      ?.split(";")
      .find((directive) => directive.trim().startsWith("connect-src "));
    expect(connect).toContain("https://logging.sjer.red");
  });

  test("allows instrumented static sites to reach Errors", () => {
    for (const hostname of [
      "stocks.sjer.red",
      "docs.ts-mc.net",
      "wiki.sjer.red",
      "glitter-boys.com",
      "ppl.glitter-boys.com",
      "cook.sjer.red",
      "webring.sjer.red",
      "cross-compilers.sjer.red",
      "sjer.red",
      "better-skill-capped.com",
    ]) {
      const site = staticSites.find((entry) => entry.hostname === hostname);
      const connect = site?.responseHeaders?.["Content-Security-Policy"]
        ?.split(";")
        .find((directive) => directive.trim().startsWith("connect-src "));
      expect(connect, `${hostname} must reach Errors`).toContain(
        "https://logging.sjer.red",
      );
    }
  });

  test("allows landing pages to report browser errors", () => {
    const site = staticSites.find(
      (entry) => entry.hostname === "public.ts-mc.net",
    );
    const connect = site?.responseHeaders?.["Content-Security-Policy"]
      ?.split(";")
      .find((directive) => directive.trim().startsWith("connect-src "));
    expect(connect).toContain("https://logging.sjer.red");
  });

  test("marks only the intended non-public hosts with disallowCrawlers", () => {
    const disallowed = staticSites
      .filter((site) => site.disallowCrawlers === true)
      .map((site) => site.hostname)
      .toSorted();
    expect(disallowed).toEqual([
      "beta.scout-for-lol.com",
      "ppl.glitter-boys.com",
      "public.sjer.red",
      "stocks.sjer.red",
    ]);

    for (const permissive of [
      "design.scout-for-lol.com",
      "download.scout-for-lol.com",
      "scout-for-lol.com",
      "sjer.red",
    ]) {
      const site = staticSites.find((entry) => entry.hostname === permissive);
      expect(site?.disallowCrawlers).not.toBe(true);
    }
  });

  test("defines explicit CSPs for every newly covered static site", () => {
    const expectedDirectives: Record<string, string[]> = {
      "sjer.red": [
        "https://t.sjer.red",
        "https://logging.sjer.red",
        "https://bugsink.sjer.red",
        "media-src 'self'",
        "worker-src 'self' blob:",
        "frame-ancestors 'none'",
      ],
      "cook.sjer.red": [
        "https://t.sjer.red",
        "img-src 'self' data:",
        "frame-ancestors 'none'",
      ],
      "cross-compilers.sjer.red": [
        "default-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "object-src 'none'",
        "frame-ancestors 'none'",
      ],
      "better-skill-capped.com": [
        "https://t.sjer.red",
        "https://logging.sjer.red",
        "https://bugsink.sjer.red",
        "https://ddragon.leagueoflegends.com",
        "https://d20k8dfo6rtj2t.cloudfront.net",
        "https://ik.imagekit.io",
        "https://sc-video.skill-capped.com",
        "https://www.skill-capped.com",
        "media-src 'self' https://d20k8dfo6rtj2t.cloudfront.net https://sc-video.skill-capped.com",
        "worker-src 'self' blob:",
        "frame-ancestors 'none'",
      ],
      "resume.sjer.red": [
        "https://t.sjer.red",
        "object-src 'self'",
        "frame-ancestors 'self'",
      ],
      "statically-typed.com": [
        "default-src 'none'",
        "style-src 'self'",
        "font-src 'self'",
        "img-src 'self' data:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ],
      "webring.sjer.red": [
        "https://t.sjer.red",
        "img-src 'self' data:",
        "frame-ancestors 'none'",
      ],
      "stocks.sjer.red": [
        "https://t.sjer.red",
        "https://fonts.googleapis.com",
        "https://fonts.gstatic.com",
        "frame-ancestors 'none'",
      ],
      "ppl.glitter-boys.com": [
        "https://t.sjer.red",
        "https://d3js.org",
        "frame-ancestors 'none'",
      ],
    };

    for (const [hostname, snippets] of Object.entries(expectedDirectives)) {
      const site = staticSites.find((entry) => entry.hostname === hostname);
      const csp = site?.responseHeaders?.["Content-Security-Policy"];
      expect(csp, `CSP missing for ${hostname}`).toBeDefined();
      for (const snippet of snippets) {
        expect(csp, `${hostname} CSP missing ${snippet}`).toContain(snippet);
      }
    }
  });

  test("renders IndexNow key on indexable sites and /robots.txt on disallowed sites", () => {
    const caddyfile = generateCaddyfile({
      sites: staticSites,
      s3Endpoint: "https://seaweedfs.example.test",
      indexNowKey: INDEXNOW_KEY,
    });
    const hostBlock = (hostname: string): string => {
      const found = caddyfile
        .split(/^(?=http:\/\/)/m)
        .find((candidate) => candidate.startsWith(`http://${hostname} {`));
      if (found === undefined) throw new Error(`missing block for ${hostname}`);
      return found;
    };

    for (const disallowed of [
      "beta.scout-for-lol.com",
      "ppl.glitter-boys.com",
      "public.sjer.red",
      "stocks.sjer.red",
    ]) {
      const block = hostBlock(disallowed);
      expect(block).toContain(`X-Robots-Tag "noindex, nofollow"`);
      expect(block).toContain("handle /robots.txt {");
      expect(block).not.toContain(`handle /${INDEXNOW_KEY}.txt`);
    }

    for (const indexable of [
      "sjer.red",
      "scout-for-lol.com",
      "design.scout-for-lol.com",
      "download.scout-for-lol.com",
      "public.ts-mc.net",
      "join.ts-mc.net",
    ]) {
      const block = hostBlock(indexable);
      expect(block).not.toContain("X-Robots-Tag");
      expect(block).not.toContain("handle /robots.txt {");
      expect(block).toContain(`handle /${INDEXNOW_KEY}.txt {`);
    }
  });
});
