import react from "@vitejs/plugin-react";
import {
  defineConfig,
  type AliasOptions,
  type BuildEnvironmentOptions,
  type CSSOptions,
  type PluginOption,
  type ProxyOptions,
  type ServerOptions,
  type UserConfig,
} from "vite";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_OUT_DIR = "dist/client";

export type ConsoleViteConfigOptions = {
  /** Dev server port on `host` (default `127.0.0.1`). */
  readonly port?: number;
  /** Dev server host. Defaults to `"127.0.0.1"`. */
  readonly host?: string;
  /** Fail when `port` is already in use instead of incrementing. Defaults to `true`. */
  readonly strictPort?: boolean;
  /**
   * Local API port used to construct `http://127.0.0.1:<apiPort>` targets for
   * `proxyRoutes`. Overridden by `apiTarget` when both are provided.
   */
  readonly apiPort?: number;
  /** Explicit API origin for `proxyRoutes` (e.g. `"http://127.0.0.1:7341"`). */
  readonly apiTarget?: string;
  /** Route prefixes proxied to `apiTarget` / `apiPort` during `vite dev`. */
  readonly proxyRoutes?: readonly string[];
  /** Explicit Vite proxy map; merged on top of entries built from `proxyRoutes`. */
  readonly proxy?: Readonly<Record<string, string | ProxyOptions>>;
  /** Vite project root directory. */
  readonly root?: string;
  /** Public base path for built and served assets. */
  readonly base?: string;
  /** Build output directory. Defaults to `"dist/client"`. */
  readonly outDir?: string;
  /** Extra Vite plugins appended after `@vitejs/plugin-react`. */
  readonly plugins?: readonly PluginOption[];
  /** Module resolution aliases (`resolve.alias`). */
  readonly alias?: AliasOptions;
  /** Package names to deduplicate across workspace boundaries (`resolve.dedupe`). */
  readonly dedupe?: readonly string[];
  /** Global constant replacements (`define`). */
  readonly define?: Record<string, unknown>;
  /** Extra `build` options merged on top of `{ outDir, emptyOutDir: true, sourcemap: true }`. */
  readonly build?: BuildEnvironmentOptions;
  /** Extra `css` options. */
  readonly css?: CSSOptions;
  /** Extra `worker` options. */
  readonly worker?: UserConfig["worker"];
  /** Extra `server` options merged under explicit `host`/`port`/`strictPort`/`proxy`. */
  readonly server?: Omit<
    ServerOptions,
    "host" | "port" | "strictPort" | "proxy"
  >;
};

function buildProxyMap(
  options: Pick<
    ConsoleViteConfigOptions,
    "apiPort" | "apiTarget" | "proxyRoutes" | "proxy"
  >,
): Record<string, string | ProxyOptions> | undefined {
  const routes = options.proxyRoutes ?? [];
  let routeEntries: Record<string, string | ProxyOptions> = {};
  if (routes.length > 0) {
    const target =
      options.apiTarget ??
      (options.apiPort === undefined
        ? undefined
        : `http://127.0.0.1:${String(options.apiPort)}`);
    if (target === undefined) {
      throw new Error(
        "createConsoleViteConfig: proxyRoutes requires apiPort or apiTarget",
      );
    }
    routeEntries = Object.fromEntries(routes.map((route) => [route, target]));
  }
  const merged = { ...routeEntries, ...options.proxy };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function buildResolveConfig(
  options: Pick<ConsoleViteConfigOptions, "alias" | "dedupe">,
): UserConfig["resolve"] | undefined {
  const resolve: NonNullable<UserConfig["resolve"]> = {};
  if (options.alias !== undefined) resolve.alias = options.alias;
  if (options.dedupe !== undefined && options.dedupe.length > 0) {
    resolve.dedupe = [...options.dedupe];
  }
  return Object.keys(resolve).length > 0 ? resolve : undefined;
}

function buildServerConfig(options: ConsoleViteConfigOptions): ServerOptions {
  const proxy = buildProxyMap(options);
  const server: ServerOptions = {
    ...options.server,
    host: options.host ?? DEFAULT_HOST,
    strictPort: options.strictPort ?? true,
  };
  if (options.port !== undefined) server.port = options.port;
  if (proxy !== undefined) server.proxy = proxy;
  return server;
}

/**
 * Shared Vite configuration for first-party operator consoles.
 *
 * Emits browser bundles with `@vitejs/plugin-react`, sourcemaps enabled, and
 * `dist/client` as the default output directory, and configures a loopback
 * development server with optional API proxying.
 */
export function createConsoleViteConfig(
  options: ConsoleViteConfigOptions = {},
): UserConfig {
  const config: UserConfig = {
    plugins: [react(), ...(options.plugins ?? [])],
    build: {
      outDir: options.outDir ?? DEFAULT_OUT_DIR,
      emptyOutDir: true,
      sourcemap: true,
      ...options.build,
    },
    server: buildServerConfig(options),
  };

  const resolve = buildResolveConfig(options);
  if (resolve !== undefined) config.resolve = resolve;
  if (options.root !== undefined) config.root = options.root;
  if (options.base !== undefined) config.base = options.base;
  if (options.define !== undefined) config.define = options.define;
  if (options.css !== undefined) config.css = options.css;
  if (options.worker !== undefined) config.worker = options.worker;

  return defineConfig(config);
}
