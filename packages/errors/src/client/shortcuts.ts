import {
  createShortcutRegistry,
  nextRowKey,
  type Shortcut,
  type ShortcutRegistry,
  type ShortcutRegistryOptions,
} from "@shepherdjerred/console-ui";
import { useCallback, type RefCallback } from "react";

const SHORTCUT_GROUPS = ["General", "Issues", "Issue detail"] as const;
const ISSUES_SCOPE = "issues";
const DETAIL_SCOPE = "issue-detail";

type GlobalHandlers = {
  readonly onOpenShortcuts: () => void;
  readonly onUndo: () => boolean;
};

type IssuesHandlers = {
  readonly onStep: (delta: 1 | -1) => boolean;
  readonly onOpen: () => boolean;
  readonly onToggleSelect: () => boolean;
  readonly onResolve: () => boolean;
  readonly onMute: () => boolean;
  readonly onClearSelection: () => boolean;
};

type DetailHandlers = {
  readonly onNewerEvent: () => boolean;
  readonly onOlderEvent: () => boolean;
  readonly onResolve: () => boolean;
  readonly onMute: () => boolean;
};

const createRegistry = (
  options: ShortcutRegistryOptions = {},
): ShortcutRegistry =>
  createShortcutRegistry({ groups: SHORTCUT_GROUPS, ...options });

/** App-wide keyboard shortcut registry for the Errors console. */
export const shortcutRegistry: ShortcutRegistry = createRegistry();

const globalEntries = (
  get: () => GlobalHandlers | undefined,
): readonly Shortcut[] => [
  {
    id: "palette",
    keys: "Mod+K",
    description: "Search and commands",
    group: "General",
    anywhere: true,
  },
  {
    id: "undo",
    keys: "Mod+Z",
    description: "Undo last triage action",
    group: "General",
    run: () => get()?.onUndo() ?? false,
  },
  {
    id: "shortcuts",
    keys: "?",
    description: "Keyboard shortcuts",
    group: "General",
    run: () => {
      const h = get();
      if (h === undefined) return false;
      h.onOpenShortcuts();
      return true;
    },
  },
];

const scoped = (
  scope: string,
  group: string,
  rows: readonly (readonly [string, string, string, () => boolean, false?])[],
): readonly Shortcut[] =>
  rows.map(([id, keys, description, run, sheet]) => ({
    id,
    keys,
    description,
    group,
    scope,
    ...(sheet === false ? { sheet } : {}),
    run,
  }));

const issuesEntries = (
  get: () => IssuesHandlers | undefined,
): readonly Shortcut[] =>
  scoped(ISSUES_SCOPE, "Issues", [
    ["issue-next", "j", "Next issue", () => get()?.onStep(1) ?? false],
    ["issue-prev", "k", "Previous issue", () => get()?.onStep(-1) ?? false],
    [
      "issue-open",
      "Enter",
      "Open focused issue",
      () => get()?.onOpen() ?? false,
    ],
    [
      "issue-open-o",
      "o",
      "Open focused issue",
      () => get()?.onOpen() ?? false,
      false,
    ],
    [
      "issue-select",
      "x",
      "Select focused issue",
      () => get()?.onToggleSelect() ?? false,
    ],
    [
      "issue-resolve",
      "e",
      "Resolve selected or focused issue",
      () => get()?.onResolve() ?? false,
    ],
    [
      "issue-mute",
      "m",
      "Mute selected or focused issue",
      () => get()?.onMute() ?? false,
    ],
    [
      "issue-clear-selection",
      "Escape",
      "Clear selection",
      () => get()?.onClearSelection() ?? false,
    ],
  ]);

const detailEntries = (
  get: () => DetailHandlers | undefined,
): readonly Shortcut[] =>
  scoped(DETAIL_SCOPE, "Issue detail", [
    ["event-newer", "[", "Newer event", () => get()?.onNewerEvent() ?? false],
    ["event-older", "]", "Older event", () => get()?.onOlderEvent() ?? false],
    [
      "detail-resolve",
      "e",
      "Resolve or reopen issue",
      () => get()?.onResolve() ?? false,
    ],
    [
      "detail-mute",
      "m",
      "Mute or unmute issue",
      () => get()?.onMute() ?? false,
    ],
  ]);

const globalMap = new WeakMap<ShortcutRegistry, GlobalHandlers>();
const issuesMap = new WeakMap<ShortcutRegistry, IssuesHandlers>();
const detailMap = new WeakMap<ShortcutRegistry, DetailHandlers>();

function useGlobal(
  handlers: GlobalHandlers,
  registry = shortcutRegistry,
): RefCallback<HTMLElement> {
  globalMap.set(registry, handlers);
  return useCallback(
    (el: HTMLElement | null) =>
      el === null
        ? undefined
        : registry.register(globalEntries(() => globalMap.get(registry))),
    [registry],
  );
}

function useScoped<H>(
  spec: {
    readonly scope: string;
    readonly map: WeakMap<ShortcutRegistry, H>;
    readonly entries: (get: () => H | undefined) => readonly Shortcut[];
  },
  handlers: H,
  registry: ShortcutRegistry,
): RefCallback<HTMLElement> {
  spec.map.set(registry, handlers);
  return useCallback(
    (el: HTMLElement | null) => {
      if (el === null) return;
      const unreg = registry.register(
        spec.entries(() => spec.map.get(registry)),
      );
      const deact = registry.activateScope(spec.scope);
      return () => {
        deact();
        unreg();
      };
    },
    [registry, spec],
  );
}

const ISSUES_SPEC = {
  scope: ISSUES_SCOPE,
  map: issuesMap,
  entries: issuesEntries,
};
const DETAIL_SPEC = {
  scope: DETAIL_SCOPE,
  map: detailMap,
  entries: detailEntries,
};

const useIssues = (
  handlers: IssuesHandlers,
  registry = shortcutRegistry,
): RefCallback<HTMLElement> => useScoped(ISSUES_SPEC, handlers, registry);

const useDetail = (
  handlers: DetailHandlers,
  registry = shortcutRegistry,
): RefCallback<HTMLElement> => useScoped(DETAIL_SPEC, handlers, registry);

function useIssuesTriage<T extends { readonly id: string }, S>(opts: {
  readonly items: readonly T[];
  readonly rowKeys: readonly string[];
  readonly byId: ReadonlyMap<string, T>;
  readonly selectedIds: ReadonlySet<string>;
  readonly activeCurrentRowKey: string | undefined;
  readonly isMutating: boolean;
  readonly setCurrentRowKey: (key: string) => void;
  readonly onSelectionChange: (ids: ReadonlySet<string>) => void;
  readonly onOpen: (item: T) => void;
  readonly onTriage: (targets: readonly T[], nextState: S) => void;
  readonly nextResolve: (targets: readonly T[]) => S;
  readonly nextMute: (targets: readonly T[]) => S;
}): RefCallback<HTMLElement> {
  const focused = () =>
    opts.activeCurrentRowKey === undefined
      ? undefined
      : opts.byId.get(opts.activeCurrentRowKey);
  const run = (pick: (list: readonly T[]) => S): boolean => {
    if (opts.isMutating) return false;
    const item = focused();
    const list =
      opts.selectedIds.size > 0
        ? opts.items.filter((i) => opts.selectedIds.has(i.id))
        : item === undefined
          ? []
          : [item];
    if (list.length === 0) return false;
    opts.onTriage(list, pick(list));
    return true;
  };
  return useIssues({
    onStep: (delta) => {
      const next = nextRowKey(opts.rowKeys, opts.activeCurrentRowKey, delta);
      if (next === undefined) return false;
      opts.setCurrentRowKey(next);
      if (typeof document !== "undefined")
        document
          .querySelector(`tr[data-key="${CSS.escape(next)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      return true;
    },
    onOpen: () => {
      const item = focused();
      if (item === undefined) return false;
      opts.onOpen(item);
      return true;
    },
    onToggleSelect: () => {
      const key = opts.activeCurrentRowKey ?? opts.rowKeys[0];
      if (key === undefined) return false;
      opts.setCurrentRowKey(key);
      const next = new Set(opts.selectedIds);
      if (!next.delete(key)) next.add(key);
      opts.onSelectionChange(next);
      return true;
    },
    onResolve: () => run(opts.nextResolve),
    onMute: () => run(opts.nextMute),
    onClearSelection: () => {
      if (opts.selectedIds.size === 0) return false;
      opts.onSelectionChange(new Set());
      return true;
    },
  });
}

export const errorsShortcuts = {
  ISSUES_SCOPE,
  DETAIL_SCOPE,
  createRegistry,
  globalEntries,
  issuesEntries,
  detailEntries,
  useGlobal,
  useIssues,
  useIssuesTriage,
  useDetail,
} as const;
