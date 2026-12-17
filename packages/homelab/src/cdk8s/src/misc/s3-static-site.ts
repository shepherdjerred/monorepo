import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { Chart, JsonPatch, ApiObject, Size } from "cdk8s";
import { Construct } from "constructs";
import {
  platformModel,
  type PublicHostname,
} from "homelab/src/platform-model.ts";
import {
  Capability,
  ConfigMap,
  Cpu,
  Deployment,
  DeploymentStrategy,
  Probe as KubeletProbe,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { withCommonProps } from "./common.ts";
import { applyUserNamespaces } from "./user-namespaces.ts";
import { Probe } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import {
  mailPolicyText,
  type MailPolicy,
} from "homelab/src/domain-registry.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  renderHeaderBlock,
  renderHeaderValues,
} from "./static-site-headers.ts";

export type MailPolicyHost = {
  hostname: string;
  policy: MailPolicy;
};

export type StaticSiteProbeConfig = {
  endpoint: string;
  path: `/${string}`;
  module?: string;
};

/**
 * Caddy reverse-proxy rule for a site. Used to route specific paths to an
 * in-cluster backend instead of falling through to the s3proxy bucket.
 *
 * When `rewriteTo` is set, Caddy rewrites the request path to that value
 * before proxying — e.g. publicly exposing `/api/healthz` while the backend
 * only serves `/healthz`.
 *
 * Ordering: `generateCaddyfile` sorts entries by `path` length descending so
 * longer/narrower paths (e.g. `/api/healthz`) emit before broader prefixes
 * (e.g. `/api/*`) that would otherwise shadow them in `handle` matching order.
 */
export type StaticSiteReverseProxy = {
  path: string;
  upstream: string;
  rewriteTo?: string;
};

/**
 * SPA-style fallback for client-side routing. Extensionless paths under
 * `pathPrefix` are rewritten to `fallbackPath` before the bucket lookup so
 * successful document responses retain HTTP 200. Missing assets still 404.
 *
 * Without this, deep links like `/app/g/123/audit` (handled client-side by
 * React Router) would 404 on hard-refresh because the bucket has no object
 * at that key.
 */
export type StaticSiteSpaFallback = {
  pathPrefix: string;
  fallbackPath: string;
  /** Headers applied only inside this routed prefix. */
  responseHeaders?: Record<string, string | null>;
};

/**
 * Another hostname that serves a site's bucket, with the site's headers,
 * proxies and fallbacks. `rootPath` is the bucket directory its `/` serves, so
 * a page deep in the bucket can be the alias's front page with HTTP 200 and no
 * redirect. Every other path is the bucket's own, which is how the page's
 * root-relative assets resolve on the alias.
 */
export type StaticSiteAlias = {
  hostname: string;
  rootPath?: `/${string}/`;
};

export type StaticSiteConfig = {
  hostname: string;
  bucket: string;
  aliases?: StaticSiteAlias[];
  indexFile?: string;
  notFoundPage?: string;
  probes?: StaticSiteProbeConfig[];
  reverseProxies?: StaticSiteReverseProxy[];
  spaFallbacks?: StaticSiteSpaFallback[];
  /**
   * When true, discourages search-engine crawling and indexing by serving a
   * disallow-all `/robots.txt` and adding `X-Robots-Tag: noindex, nofollow`
   * (unless overridden in `responseHeaders`). Also omits the IndexNow key
   * verification route.
   */
  disallowCrawlers?: boolean;
  /**
   * Per-site response-header overrides. Merged on top of `defaultResponseHeaders`
   * in `static-site-headers.ts` (which apply to every site). Set a value to override; set to `null` to delete
   * a default (rendered as `-HeaderName` in the Caddyfile).
   *
   * The merged set is rendered as a single `header { ... }` block at the top of
   * the site, which Caddy applies to all responses — including those proxied
   * through `reverseProxies` upstreams.
   */
  responseHeaders?: Record<string, string | null>;
};

export type S3StaticSitesProps = {
  sites: StaticSiteConfig[];
  mailPolicies?: MailPolicyHost[];
  s3Endpoint: string;
  s3Region?: string;
  credentialsSecretName: string;
  /** Public IndexNow key served at `/<key>.txt` on indexable sites. */
  indexNowKey?: string;
};

export type CaddyfileGeneratorProps = Omit<
  S3StaticSitesProps,
  "credentialsSecretName"
>;

export const STATIC_SITE_HTTP_PORT = 8080;
export const STATIC_SITE_METRICS_PORT = 9180;

/** The tunnel route of a host this origin serves: the model's static-site origin. */
function originRoute(hostname: string): PublicHostname {
  return { hostname, ...platformModel.staticSiteOrigin };
}

/** A hostname the origin answers on: a site's own, or one of its aliases. */
type ServedHost = {
  site: StaticSiteConfig;
  hostname: string;
  rootPath: string | undefined;
  alias: boolean;
};

function servedHosts(site: StaticSiteConfig): ServedHost[] {
  return [
    { site, hostname: site.hostname, rootPath: undefined, alias: false },
    ...(site.aliases ?? []).map((alias) => ({
      site,
      hostname: alias.hostname,
      rootPath: alias.rootPath,
      alias: true,
    })),
  ];
}

function validateIndexNowKey(key: string | undefined): string | undefined {
  if (key === undefined || key === "") return undefined;
  if (!/^[a-z0-9-]+$/i.test(key)) {
    throw new Error(
      `Invalid indexNowKey '${key}': must contain only ASCII letters, digits, and hyphens.`,
    );
  }
  return key;
}

function renderControlBlock(
  disallowCrawlers: boolean,
  indexNowKey: string | undefined,
): string {
  if (disallowCrawlers) {
    return `\thandle /robots.txt {\n\t\theader Content-Type "text/plain; charset=utf-8"\n\t\trespond \`User-agent: *\nDisallow: /\n\` 200\n\t}`;
  }
  if (indexNowKey !== undefined) {
    return `\thandle /${indexNowKey}.txt {\n\t\theader Content-Type "text/plain; charset=utf-8"\n\t\trespond "${indexNowKey}" 200\n\t}`;
  }
  return "";
}

function renderSiteBlock(
  { site, hostname, rootPath }: ServedHost,
  region: string,
  endpoint: string,
  indexNowKey: string | undefined,
): string {
  const indexFile = site.indexFile ?? "index.html";
  const notFoundPage = site.notFoundPage ?? "404.html";
  const address = hostname.includes("://") ? hostname : `http://${hostname}`;
  const disallowCrawlers = site.disallowCrawlers === true;

  // `handle` blocks evaluate in registration order, not by specificity.
  // Sort by literal path length descending so narrower paths win over broader prefixes.
  const proxies = (site.reverseProxies ?? []).toSorted(
    (a, b) => b.path.length - a.path.length,
  );
  const proxyBlocks = proxies
    .map((proxy) => {
      const rewriteLine =
        proxy.rewriteTo === undefined
          ? ""
          : `\t\trewrite * ${proxy.rewriteTo}\n`;
      return `\thandle ${proxy.path} {\n${rewriteLine}\t\treverse_proxy ${proxy.upstream} {\n\t\t\tlb_policy round_robin\n\t\t\tlb_try_duration 5s\n\t\t}\n\t}`;
    })
    .join("\n\n");

  const renderS3Proxy = (notFound: string): string =>
    `\t\ts3proxy {\n\t\t\tbucket ${site.bucket}\n\t\t\tregion ${region}\n\t\t\tindex ${indexFile}\n\t\t\terrors 404 ${notFound}\n\t\t\tendpoint ${endpoint}\n\t\t\tforce_path_style\n\t\t}`;

  const spaBlocks = (site.spaFallbacks ?? [])
    .map((spa) => {
      const routeHeaders = renderHeaderValues(
        new Map(Object.entries(spa.responseHeaders ?? {})),
        2,
        false,
      );
      return `\thandle ${spa.pathPrefix} {\n${routeHeaders ? `${routeHeaders}\n` : ""}\t\t@spaDocument {\n\t\t\tnot path_regexp \\.[^/]+$\n\t\t}\n\t\trewrite @spaDocument ${spa.fallbackPath}\n${renderS3Proxy(spa.fallbackPath)}\n\t}`;
    })
    .join("\n\n");

  // Caddy's `redir` has a lower ordinal than `handle`; exclude handle-owned paths.
  const exclusionPaths = [
    ...proxies.map((p) => p.path),
    ...(site.spaFallbacks ?? []).map((s) => s.pathPrefix),
  ];
  const noTrailingSlashMatcher =
    exclusionPaths.length === 0
      ? `\t@noTrailingSlash path_regexp ^/[^.]*[^/]$`
      : `\t@noTrailingSlash {\n\t\tpath_regexp ^/[^.]*[^/]$\n\t\tnot path ${exclusionPaths.join(" ")}\n\t}`;

  const effectiveHeaders = disallowCrawlers
    ? { "X-Robots-Tag": "noindex, nofollow", ...site.responseHeaders }
    : site.responseHeaders;
  const headerBlock = renderHeaderBlock(effectiveHeaders);
  const controlBlock = renderControlBlock(disallowCrawlers, indexNowKey);
  const rootRewrite =
    rootPath === undefined
      ? ""
      : `\n\t# Serve ${rootPath} at the root of this hostname, without a redirect\n\trewrite / ${rootPath}\n`;

  return `${address} {
${headerBlock ? `${headerBlock}\n\n` : ""}\t# Redirect directory-style paths to include trailing slash
\t# Matches paths like /foo/bar but not /foo/bar/ or /foo/bar.html
${noTrailingSlashMatcher}
\tredir @noTrailingSlash {uri}/ 301
${rootRewrite}${controlBlock ? `\n${controlBlock}\n` : ""}${proxyBlocks ? `\n${proxyBlocks}\n` : ""}${spaBlocks ? `\n${spaBlocks}\n` : ""}
\thandle {
${renderS3Proxy(notFoundPage)}
\t}
}
`;
}

/**
 * Generates a Caddyfile for S3 static sites.
 * Exported for testing/validation purposes.
 */
export function generateCaddyfile(props: CaddyfileGeneratorProps): string {
  const indexNowKey = validateIndexNowKey(props.indexNowKey);
  const region = `{$S3_REGION:${props.s3Region ?? "us-east-1"}}`;
  const endpoint = `{$S3_ENDPOINT:${props.s3Endpoint}}`;

  const blocks: string[] = [
    `{\n\torder s3proxy last\n\tauto_https off\n\thttp_port ${STATIC_SITE_HTTP_PORT.toString()}\n\tmetrics\n}\n\n:${STATIC_SITE_METRICS_PORT.toString()} {\n\tmetrics /metrics\n}\n`,
    ...props.sites
      .flatMap((entry) => servedHosts(entry))
      .map((host) => renderSiteBlock(host, region, endpoint, indexNowKey)),
  ];

  for (const host of props.mailPolicies ?? []) {
    const policy = mailPolicyText(host.policy);
    blocks.push(
      `http://${host.hostname} {\n\theader {\n\t\tContent-Type "text/plain; charset=utf-8"\n\t\tCache-Control "no-store"\n\t\tX-Content-Type-Options "nosniff"\n\t\t-Server\n\t}\n\thandle /.well-known/mta-sts.txt {\n\t\trespond \`${policy}\` 200\n\t}\n\thandle {\n\t\trespond "Not found" 404\n\t}\n}\n`,
    );
  }

  return blocks.join("\n");
}

function hostnameSlug(hostname: string): string {
  return hostname.replaceAll(".", "-");
}

function probeTargetUrl(hostname: string, path: `/${string}`): string {
  return `https://${hostname}${path === "/" ? "" : path}`;
}

function probeConfigs(
  site: StaticSiteConfig,
): Required<StaticSiteProbeConfig>[] {
  const configs: Required<StaticSiteProbeConfig>[] = [
    { endpoint: "root", path: "/", module: "http_2xx" },
    ...(site.probes ?? []).map((probe) => ({
      endpoint: probe.endpoint,
      path: probe.path,
      module: probe.module ?? "http_2xx",
    })),
  ];

  // `endpoint` becomes part of the Probe construct ID and metadata name; a
  // collision would make cdk8s synth fail with a hard-to-trace duplicate-id
  // error. Surface it here with the offending site for fast debugging. The
  // "root" endpoint is reserved for the implicit homepage probe above, so
  // user-provided probes cannot reuse that name.
  const seen = new Set<string>();
  for (const probe of configs) {
    if (seen.has(probe.endpoint)) {
      throw new Error(
        `Duplicate probe endpoint '${probe.endpoint}' for site '${site.hostname}' — endpoints must be unique, and 'root' is reserved for the homepage probe.`,
      );
    }
    seen.add(probe.endpoint);
  }

  return configs;
}

/**
 * An alias exists to answer at its own address, so its one probe fails on a
 * redirect. The paths behind it are the site's, which the site's probes cover.
 */
const ALIAS_PROBES: Required<StaticSiteProbeConfig>[] = [
  { endpoint: "root", path: "/", module: "http_200_no_redirect" },
];

export class S3StaticSites extends Construct {
  public readonly service: Service;
  public readonly deployment: Deployment;

  constructor(scope: Construct, id: string, props: S3StaticSitesProps) {
    super(scope, id);

    const chart = Chart.of(this);
    const namespace = chart.namespace;

    const caddyfile = generateCaddyfile(props);
    // Pod-template annotation so ConfigMap changes trigger a rollout. K8s
    // propagates ConfigMap volume updates, but Caddy won't re-read its
    // Caddyfile without a SIGUSR1 or pod restart, and the cluster doesn't
    // run a config-reloader controller.
    const caddyfileHash = new Bun.CryptoHasher("sha256")
      .update(caddyfile)
      .digest("hex")
      .slice(0, 12);

    const configMap = new ConfigMap(this, "caddyfile", {
      metadata: {
        name: "s3-static-sites-caddyfile",
      },
      data: {
        Caddyfile: caddyfile,
      },
    });

    const caddyfileVolume = Volume.fromConfigMap(
      this,
      "caddyfile-volume",
      configMap,
      {
        name: "caddyfile",
        items: {
          Caddyfile: { path: "Caddyfile" },
        },
      },
    );

    const deployment = new Deployment(this, "deployment", {
      replicas: 1,
      strategy: DeploymentStrategy.rollingUpdate(),
      metadata: {
        name: "s3-static-sites",
        annotations: {
          "ignore-check.kube-linter.io/no-read-only-root-fs":
            "Caddy requires writable filesystem for runtime data",
        },
      },
      // The public pod's NetworkPolicy selects it by this label, so the
      // namespace's other pod (the tailnet-only gateway) is not covered by it.
      podMetadata: { labels: { app: "s3-static-sites" } },
    });
    applyUserNamespaces(deployment);

    const dataVolume = Volume.fromEmptyDir(this, "caddy-data", "caddy-data");
    const configVolume = Volume.fromEmptyDir(
      this,
      "caddy-config",
      "caddy-config",
    );

    const credentialsSecret = Secret.fromSecretName(
      chart,
      "s3-credentials-secret",
      props.credentialsSecretName,
    );

    const container = deployment.addContainer(
      withCommonProps({
        resources: {
          cpu: { request: Cpu.millis(25) },
          memory: { request: Size.mebibytes(64) },
        },
        name: "caddy",
        image: firstPartyImageRecipe("caddy-s3proxy"),
        ports: [
          { number: STATIC_SITE_HTTP_PORT },
          { name: "metrics", number: STATIC_SITE_METRICS_PORT },
        ],
        startup: KubeletProbe.fromTcpSocket({
          port: STATIC_SITE_HTTP_PORT,
          failureThreshold: 3,
        }),
        envVariables: {
          ...seaweedfsS3.credentialsEnv(credentialsSecret),
        },
        securityContext: {
          readOnlyRootFilesystem: false,
          user: 1000,
          group: 1000,
          capabilities: {
            drop: [Capability.ALL],
          },
          seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
        },
      }),
    );

    container.mount("/etc/caddy", caddyfileVolume);
    container.mount("/data", dataVolume);
    container.mount("/config", configVolume);

    const envFromPatch = JsonPatch.add(
      "/spec/template/spec/containers/0/envFrom",
      [
        {
          secretRef: {
            name: props.credentialsSecretName,
          },
        },
      ],
    );
    ApiObject.of(deployment).addJsonPatch(envFromPatch);

    deployment.podMetadata.addAnnotation("caddyfile-hash", caddyfileHash);

    this.deployment = deployment;

    const serviceLabels = { app: "s3-static-sites" };
    this.service = new Service(this, "service", {
      metadata: {
        name: "s3-static-sites",
        labels: serviceLabels,
      },
      selector: deployment,
      ports: [
        { name: "http", port: 80, targetPort: STATIC_SITE_HTTP_PORT },
        {
          name: "metrics",
          port: STATIC_SITE_METRICS_PORT,
          targetPort: STATIC_SITE_METRICS_PORT,
        },
      ],
    });

    createServiceMonitor(chart, {
      name: "s3-static-sites",
      namespace,
      matchLabels: serviceLabels,
    });

    const bindAndProbe = (
      hostname: string,
      probes: readonly Required<StaticSiteProbeConfig>[],
      omitSuffix = false,
    ) => {
      createCloudflareTunnelBinding(this, `tunnel-${hostnameSlug(hostname)}`, {
        serviceName: this.service.name,
        namespace,
        hostname: originRoute(hostname),
        disableDnsUpdates: true,
        disableProbe: true,
        port: 80,
      });

      for (const probe of probes) {
        const bare = omitSuffix || probe.endpoint === "root";
        const nameSuffix = bare
          ? hostnameSlug(hostname)
          : `${hostnameSlug(hostname)}-${probe.endpoint}`;
        new Probe(this, `probe-${nameSuffix}`, {
          metadata: {
            name: `static-site-${nameSuffix}`,
            namespace,
            labels: { release: "prometheus" },
          },
          spec: {
            jobName: bare
              ? `static-site-${hostname}`
              : `static-site-${hostname}-${probe.endpoint}`,
            interval: "60s",
            module: probe.module,
            prober: {
              url: "prometheus-prometheus-blackbox-exporter.prometheus:9115",
            },
            targets: {
              staticConfig: {
                static: [probeTargetUrl(hostname, probe.path)],
                labels: {
                  endpoint: probe.endpoint,
                  path: probe.path,
                  site: hostname,
                },
              },
            },
          },
        });
      }
    };

    for (const host of props.mailPolicies ?? []) {
      bindAndProbe(
        host.hostname,
        [
          {
            endpoint: "mta-sts",
            path: "/.well-known/mta-sts.txt",
            module: "mta_sts_policy",
          },
        ],
        true,
      );
    }

    for (const { site, hostname, alias } of props.sites.flatMap((entry) =>
      servedHosts(entry),
    )) {
      bindAndProbe(hostname, alias ? ALIAS_PROBES : probeConfigs(site));
    }
  }
}
