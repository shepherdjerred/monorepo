import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

/**
 * The client half of a module: a self-contained area of the app with its own
 * navigation, commands, search, and Home cards. The composition root
 * (`src/client/modules.ts`) lists every module; the shell, the command
 * palette, and Home are driven from that list. A module's pages are routes in
 * the static route tree (`src/client/router.tsx`) under its `basePath`.
 */
export type ClientModule = {
  /** Stable kebab-case identity, shared with the module's server half. */
  readonly id: string;
  readonly title: string;
  readonly icon: LucideIcon;
  /**
   * URL prefix every page and nav entry of the module sits under: `""` for
   * the core module, `/<segment>` for every other module.
   */
  readonly basePath: string;
  readonly nav: readonly ModuleNavItem[];
  readonly commands?: readonly ModuleCommand[];
  readonly search?: ModuleSearch;
  readonly homeCards?: readonly ModuleHomeCard[];
};

export type ModuleNavItem = {
  /** The name shown under the group heading, such as "Active". */
  readonly label: string;
  /**
   * The full name used where the group is not shown, such as "Active alerts"
   * in the command palette. Defaults to `label`.
   */
  readonly title?: string;
  /**
   * Heading the navigation lists the entry under. Entries of every module
   * with the same group share one heading. Defaults to the module's `title`.
   */
  readonly group?: string;
  readonly icon: LucideIcon;
  /** Relative to the module's `basePath`; `""` is the module's index page. */
  readonly path: string;
  /** Extra words the command palette matches besides the label and group. */
  readonly keywords?: readonly string[];
  /**
   * Whether the entry appears in the left sidebar (`true` by default). Set to
   * `false` for secondary pages that remain reachable by URL, internal links,
   * and the command palette without crowding the sidebar.
   */
  readonly sidebar?: boolean;
  /**
   * Sort key within the entry's sidebar group (ascending; unset entries keep
   * declaration order after explicitly ordered entries).
   */
  readonly sidebarOrder?: number;
};

export type ModuleCommandContext = {
  /** Opens an in-app href; a query string and fragment are kept. */
  readonly navigate: (to: string) => void;
};

export type ModuleCommand = {
  /** Unique within the module. */
  readonly id: string;
  readonly label: string;
  readonly icon?: LucideIcon;
  /** Extra words the palette matches besides the label. */
  readonly keywords?: readonly string[];
  /** The console it opens; the palette omits it while that one is hidden. */
  readonly consoleId?: string;
  readonly run: (context: ModuleCommandContext) => void | Promise<void>;
};

export type ModuleSearchResult = {
  /** Unique within the module's results. */
  readonly id: string;
  /** Heading the palette lists the result under, such as "Services". */
  readonly group: string;
  readonly label: string;
  readonly detail?: string;
  /** In-app path the result opens. */
  readonly to: string;
};

/**
 * Asynchronous search over the module's own data. The palette debounces the
 * query and aborts the signal when a newer query replaces it.
 */
export type ModuleSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly ModuleSearchResult[]>;

export type ModuleHomeCard = {
  /** Unique within the module. */
  readonly id: string;
  /**
   * Renders one self-contained block on Home, including its own loading and
   * error states, including independent loading and errors for its chunk.
   */
  readonly card: ComponentType;
};

export type ResolvedNavItem = {
  readonly moduleId: string;
  readonly label: string;
  readonly title: string;
  readonly group: string;
  readonly icon: LucideIcon;
  /** Absolute link target. */
  readonly to: string;
  readonly keywords?: readonly string[];
  /** Whether the entry is rendered in the sidebar (`true` by default). */
  readonly sidebar: boolean;
  readonly sidebarOrder?: number;
};

export type ResolvedNavGroup = {
  readonly label: string;
  readonly items: readonly ResolvedNavItem[];
};

export type ModuleRegistry = {
  readonly modules: readonly ClientModule[];
  /** Every nav entry in declaration order; the command palette lists these. */
  readonly nav: readonly ResolvedNavItem[];
  /** The same entries under their group headings, in first-appearance order. */
  readonly navGroups: readonly ResolvedNavGroup[];
};

/** The one module allowed to own the root of the URL space. */
export const CORE_MODULE_ID = "core";

/**
 * Top-level URL segments the server answers itself, so no module may claim
 * them as a `basePath`.
 */
const SERVER_SEGMENTS: ReadonlySet<string> = new Set([
  "api",
  "assets",
  "healthz",
  "internal",
  "metrics",
  "readyz",
  "trpc",
]);

const MODULE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const BASE_PATH = /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Join a module `basePath` and a relative path into an absolute path. */
export function modulePath(basePath: string, path: string): string {
  if (path === "") return basePath === "" ? "/" : basePath;
  return `${basePath}/${path}`;
}

function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

/**
 * Pick the single most-specific navigation target matching `pathname`.
 * Prefix matches keep a section active on detail pages (`/services/foo` ->
 * `/services`, `/security/monorepo` -> `/security`), while a more specific
 * sibling (`/security/findings`) beats its parent (`/security`) so at most
 * one sidebar entry is marked current.
 */
export function resolveActiveNavTarget(
  pathname: string,
  groups: readonly ResolvedNavGroup[],
): string | undefined {
  const current = normalizePathname(pathname);
  let bestTarget: string | undefined;
  let bestLength = -1;
  for (const group of groups) {
    for (const item of group.items) {
      const target = normalizePathname(item.to);
      const matches =
        target === "/"
          ? current === "/"
          : current === target || current.startsWith(`${target}/`);
      if (matches && target.length > bestLength) {
        bestTarget = item.to;
        bestLength = target.length;
      }
    }
  }
  return bestTarget;
}

function firstSegment(path: string): string {
  return path.split("/")[1] ?? "";
}

function checkIdentity(module: ClientModule, seenIds: Set<string>): void {
  if (!MODULE_ID.test(module.id))
    throw new Error(`Module id "${module.id}" is not kebab-case`);
  if (seenIds.has(module.id))
    throw new Error(`Duplicate module id "${module.id}"`);
  seenIds.add(module.id);
  if (module.id === CORE_MODULE_ID) {
    if (module.basePath !== "")
      throw new Error(`The core module must use basePath ""`);
    return;
  }
  if (!BASE_PATH.test(module.basePath))
    throw new Error(
      `Module "${module.id}" needs a basePath of the form "/segment"; only the core module may use ""`,
    );
  if (SERVER_SEGMENTS.has(firstSegment(module.basePath)))
    throw new Error(
      `Module "${module.id}" basePath "${module.basePath}" is served by the server`,
    );
}

function checkRelativePath(module: ClientModule, path: string): void {
  if (path.startsWith("/") || path.endsWith("/") || path.includes("*"))
    throw new Error(
      `Module "${module.id}" path "${path}" must be relative, without a trailing slash or wildcard`,
    );
}

export type ResolveModulesOptions = {
  /**
   * Explicit ordering of sidebar group headings. Groups not listed here are
   * appended after listed groups in first-appearance order.
   */
  readonly groupOrder?: readonly string[];
};

/**
 * Validate a module list and flatten its nav entries into absolute links. A
 * broken composition fails at startup rather than as a nav link that leads
 * nowhere; `checkNavTargets` then holds every entry to the route tree.
 */
export function resolveModules(
  modules: readonly ClientModule[],
  options?: ResolveModulesOptions,
): ModuleRegistry {
  const seenIds = new Set<string>();
  for (const module of modules) checkIdentity(module, seenIds);
  checkBasePaths(modules);
  const nav = resolveNav(modules);
  return { modules, nav, navGroups: groupNav(nav, options?.groupOrder) };
}

/**
 * Every nav entry must open a page the route tree serves. `routePaths` is
 * every path the tree declares (`/services/$id` style).
 */
export function checkNavTargets(
  registry: ModuleRegistry,
  routePaths: ReadonlySet<string>,
): void {
  for (const item of registry.nav) {
    if (!routePaths.has(item.to))
      throw new Error(
        `Nav entry "${item.to}" of "${item.moduleId}" points at no declared route`,
      );
  }
}

function resolveNav(modules: readonly ClientModule[]): ResolvedNavItem[] {
  const owners = new Map<string, string>();
  return modules.flatMap((module) =>
    module.nav.map((item) => {
      checkRelativePath(module, item.path);
      const group = item.group ?? module.title;
      if (group.trim() === "")
        throw new Error(
          `Module "${module.id}" nav entry "${item.label}" has a blank group`,
        );
      const to = modulePath(module.basePath, item.path);
      const owner = owners.get(to);
      if (owner !== undefined)
        throw new Error(
          `Nav entry "${to}" is declared by both "${owner}" and "${module.id}"`,
        );
      owners.set(to, module.id);
      return {
        moduleId: module.id,
        label: item.label,
        title: item.title ?? item.label,
        group,
        icon: item.icon,
        to,
        sidebar: item.sidebar ?? true,
        ...(item.sidebarOrder === undefined
          ? {}
          : { sidebarOrder: item.sidebarOrder }),
        ...(item.keywords === undefined ? {} : { keywords: item.keywords }),
      };
    }),
  );
}

function groupNav(
  nav: readonly ResolvedNavItem[],
  groupOrder?: readonly string[],
): ResolvedNavGroup[] {
  const groups = new Map<string, ResolvedNavItem[]>();
  for (const item of nav) {
    if (!item.sidebar) continue;
    const items = groups.get(item.group) ?? [];
    items.push(item);
    groups.set(item.group, items);
  }
  const orderedLabels: string[] = [];
  if (groupOrder !== undefined) {
    for (const label of groupOrder) {
      if (groups.has(label)) orderedLabels.push(label);
    }
  }
  for (const label of groups.keys()) {
    if (!orderedLabels.includes(label)) orderedLabels.push(label);
  }
  return orderedLabels.map((label) => {
    const items = groups.get(label) ?? [];
    const sorted = items
      .map((item, index) => ({ item, index }))
      .toSorted((a, b) => {
        const orderA = a.item.sidebarOrder ?? Number.POSITIVE_INFINITY;
        const orderB = b.item.sidebarOrder ?? Number.POSITIVE_INFINITY;
        return orderA === orderB ? a.index - b.index : orderA - orderB;
      })
      .map(({ item }) => item);
    return { label, items: sorted };
  });
}

/** A module's basePath owns its whole first segment; no two modules share one. */
function checkBasePaths(modules: readonly ClientModule[]): void {
  const basePathOwners = new Map<string, string>();
  for (const module of modules) {
    if (module.id === CORE_MODULE_ID) continue;
    const owner = basePathOwners.get(module.basePath);
    if (owner !== undefined)
      throw new Error(
        `basePath "${module.basePath}" is claimed by both "${owner}" and "${module.id}"`,
      );
    basePathOwners.set(module.basePath, module.id);
  }
}
