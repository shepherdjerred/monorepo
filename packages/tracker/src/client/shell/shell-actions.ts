import type { Go } from "#client/routes/navigation.tsx";
import { toast } from "@shepherdjerred/console-ui";
import type { IssuePages } from "#client/issues/issue-list-query.ts";
import type { IssuePrefill } from "#client/issues/issue-form.tsx";
import { openPicker } from "#client/controls/open-picker.ts";
import {
  assignToMe,
  copyIds,
  copyLinks,
  pickDue,
  pickProperty,
} from "#client/controls/issue-actions.ts";
import {
  emptySelection,
  extendSelection,
  selectAll,
  selectedInOrder,
  selectionStore,
  toggleSelected,
} from "#client/controls/selection.ts";
import { focusIssueRow, visibleOrder } from "./list-navigation.ts";
import { currentActor } from "#client/data/identity.ts";
import { requestSubIssue } from "#client/hierarchy/hierarchy-actions.ts";
import { viewUrl, type SavedView } from "#client/saved-views/view-params.ts";
import { feedback } from "#client/feedback/index.ts";
import { hasAppHistory, type RouteInfo } from "./route.ts";

export type Overlay = "create" | "palette" | "help" | "identity";

export type Shell = {
  route: RouteInfo;
  list: IssuePages;
  peek: {
    identifier: string | undefined;
    open: (identifier: string) => void;
    close: () => void;
  };
  current: string | undefined;
  navigate: Go;
  overlay: Overlay | undefined;
  setOverlay: (overlay: Overlay | undefined) => void;
  selectionScope: string;
  create: (prefill?: IssuePrefill) => void;
  /** What a new issue created from this view starts with. */
  prefill: IssuePrefill;
  /** The saved views the sidebar lists, in order, and the team in view. */
  views: readonly SavedView[];
  teamKey: string | undefined;
};

type Property =
  | "state"
  | "priority"
  | "assignee"
  | "labels"
  | "project"
  | "due";

/** What issue actions apply to, and where their controls are on screen. */
export type Targets = {
  identifiers: string[];
  where: "issue" | "selection" | "row";
};

const rowSelector = (name: string, identifier: string) =>
  `[data-picker="${name}"][data-issue="${CSS.escape(identifier)}"]`;
const rowLink = (identifier: string) =>
  document.querySelector<HTMLElement>(
    `a[data-issue-row="${CSS.escape(identifier)}"]`,
  );

function neighbour<T>(items: readonly T[], index: number, delta: number) {
  return items[
    index === -1 ? 0 : Math.max(0, Math.min(items.length - 1, index + delta))
  ];
}

/** The identifiers in the order the screen shows them. */
function screenOrder(shell: Shell): readonly string[] {
  if (shell.route.view === "board") {
    return [
      ...document.querySelectorAll<HTMLAnchorElement>("a[data-issue-row]"),
    ].flatMap((card) => {
      const identifier = card.dataset["issueRow"];
      return identifier === undefined ? [] : [identifier];
    });
  }
  return visibleOrder() ?? shell.list.items.map(({ identifier }) => identifier);
}

function focusIssue(shell: Shell, identifier: string) {
  if (shell.route.view === "board") {
    const card = rowLink(identifier);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "nearest" });
    return card !== null;
  }
  return focusIssueRow(identifier);
}

/**
 * Move keyboard focus to the neighbouring issue, keeping it in view. The
 * list follows its data, since most of its rows are not in the document;
 * the board follows the cards as they are laid out in columns.
 */
function focusRow(delta: number, shell: Shell) {
  const order = screenOrder(shell);
  const next = neighbour(order, order.indexOf(shell.current ?? ""), delta);
  return next !== undefined && focusIssue(shell, next);
}

/**
 * The issues an action applies to: the open issue, else the selection,
 * else the row the keyboard rests on.
 */
export function actionTargets(shell: Shell): Targets | undefined {
  const open = shell.peek.identifier ?? shell.route.identifier;
  if (open !== undefined) {
    return { identifiers: [open], where: "issue" };
  }
  if (!shell.route.isList) {
    return;
  }
  const order = screenOrder(shell);
  const selected = selectedInOrder(
    selectionStore.read(shell.selectionScope),
    order,
  );
  if (selected.length > 0) {
    return { identifiers: selected, where: "selection" };
  }
  return shell.current !== undefined && order.includes(shell.current)
    ? { identifiers: [shell.current], where: "row" }
    : undefined;
}

/** Open the picker for a property of whatever the action applies to. */
function openProperty(name: Property, shell: Shell) {
  const targets = actionTargets(shell);
  const [first] = targets?.identifiers ?? [];
  if (targets === undefined || first === undefined) {
    return false;
  }
  const selector =
    targets.where === "issue"
      ? `#property-${name}`
      : targets.where === "selection"
        ? `#bulk-${name}`
        : rowSelector(name, first);
  const picker = document.querySelector(selector);
  if (
    picker !== null &&
    picker.getClientRects().length > 0 &&
    openPicker(picker)
  ) {
    return true;
  }
  // A property the row does not show opens from the row itself.
  const anchor = rowLink(first);
  if (anchor === null || name === "state" || name === "priority") {
    return false;
  }
  if (name === "due") {
    pickDue(targets.identifiers, anchor);
  } else {
    pickProperty(name, targets.identifiers, anchor);
  }
  return true;
}

/**
 * On an open issue, go to its "Add sub-issue" field; elsewhere open New
 * issue as a sub-issue of the one the action applies to.
 */
function addSubIssue(shell: Shell) {
  const targets = actionTargets(shell);
  const [only, ...rest] = targets?.identifiers ?? [];
  if (targets === undefined || only === undefined || rest.length > 0) {
    return false;
  }
  const field = document.querySelector<HTMLInputElement>("#add-sub-issue");
  if (field !== null && targets.where === "issue") {
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
    return true;
  }
  requestSubIssue(only);
  return true;
}

/** G 1–9: the nth saved view the sidebar lists. */
function viewActions(shell: Shell) {
  const { teamKey } = shell;
  return Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => [
      `view${String(number)}`,
      () => {
        const view = shell.views[number - 1];
        if (teamKey === undefined || view === undefined) {
          return false;
        }
        shell.navigate(viewUrl(view, { teamKey, me: currentActor().key }));
        return true;
      },
    ]),
  );
}

function selectionActions(shell: Shell) {
  const scope = shell.selectionScope;
  const listFocused = shell.route.isList && shell.peek.identifier === undefined;
  const extend = (delta: number) => () => {
    const order = screenOrder(shell);
    const { current } = shell;
    if (!listFocused || current === undefined || !order.includes(current)) {
      return false;
    }
    const next = neighbour(order, order.indexOf(current), delta);
    if (next === undefined) {
      return false;
    }
    selectionStore.update(scope, (selection) =>
      extendSelection(selection, order, current, next),
    );
    focusIssue(shell, next);
    return true;
  };
  return {
    x: () => {
      const { current } = shell;
      if (!listFocused || current === undefined) {
        return false;
      }
      feedback("select");
      selectionStore.update(scope, (selection) =>
        toggleSelected(selection, current),
      );
      return true;
    },
    J: extend(1),
    K: extend(-1),
    selectAll: () => {
      // Elsewhere ⌘ A keeps selecting the page's text.
      if (
        !listFocused ||
        document.activeElement?.closest(".issue-list, .board") == null
      ) {
        return false;
      }
      selectionStore.update(scope, () => selectAll(screenOrder(shell)));
      return true;
    },
    clear: () => {
      if (selectionStore.read(scope).ids.size === 0) {
        return false;
      }
      selectionStore.update(scope, () => emptySelection);
      return true;
    },
  };
}

/**
 * Keyboard and palette commands. Each reports whether it acted, so a key
 * that does nothing here stays with the browser.
 */
export function shellActions(shell: Shell): Record<string, () => boolean> {
  const { route, peek, navigate } = shell;
  const { items } = shell.list;
  const openIssue = peek.identifier ?? route.identifier;
  const listFocused = route.isList && peek.identifier === undefined;
  const selection = selectionActions(shell);
  const go = (to: string) => () => {
    navigate(to);
    return true;
  };
  const show = (overlay: Overlay) => () => {
    shell.setOverlay(overlay);
    return true;
  };
  const onIssue = (run: () => void) => () => {
    if (openIssue === undefined) {
      return false;
    }
    run();
    return true;
  };
  const onTargets = (run: (identifiers: string[]) => void) => () => {
    const targets = actionTargets(shell);
    if (targets === undefined) {
      return false;
    }
    run(targets.identifiers);
    return true;
  };
  const property = (name: Property) => () => openProperty(name, shell);
  const step = (delta: number, available: typeof items) => {
    const index = available.findIndex((item) => item.identifier === openIssue);
    if (index === -1) return;
    const next = available[index + delta];
    if (next === undefined) {
      // Past the last loaded issue: page the next ones in for another press.
      if (delta > 0 && shell.list.hasMore && !shell.list.loadingMore) {
        shell.list.loadMore();
      }
      return;
    }
    if (peek.identifier === undefined) {
      // The team and other keys of the address stay as they are.
      navigate(`/issues/${next.identifier}`, { keepSearch: true });
    } else {
      peek.open(next.identifier);
    }
  };
  const adjacent = (delta: number) =>
    onIssue(() => {
      if (!shell.list.loading && !shell.list.placeholder) {
        step(delta, items);
        return;
      }
      const address = location.href;
      const finish = async () => {
        try {
          const available = await shell.list.waitForItems();
          if (location.href === address) step(delta, available);
        } catch {
          if (location.href === address)
            toast.error("Could not load issues for navigation");
        }
      };
      void finish();
    });
  return {
    palette: () => {
      shell.setOverlay(shell.overlay === "palette" ? undefined : "palette");
      return true;
    },
    c: () => {
      shell.create();
      return true;
    },
    C: () => {
      shell.create(shell.prefill);
      return true;
    },
    "?": show("help"),
    "/": () => {
      const search = document.querySelector<HTMLInputElement>(
        "#issue-search, #forum-search",
      );
      search?.focus();
      return search !== null;
    },
    f: () => openPicker(document.querySelector("#filter-button")),
    undo: () => toast.undoLatest(),
    j: () => listFocused && focusRow(1, shell),
    k: () => listFocused && focusRow(-1, shell),
    ...selection,
    Enter: () => {
      const order = screenOrder(shell);
      const target =
        shell.current !== undefined && order.includes(shell.current)
          ? shell.current
          : order[0];
      if (!listFocused || target === undefined) {
        return false;
      }
      peek.open(target);
      return true;
    },
    Escape: () => {
      // The peek dialog also closes itself; `close` ignores the second call.
      if (peek.identifier !== undefined) {
        peek.close();
        return true;
      }
      if (selection.clear()) {
        return true;
      }
      if (route.view === "forum-thread") {
        if (hasAppHistory()) navigate(-1);
        else navigate("/forum");
        return true;
      }
      if (route.identifier === undefined) {
        return false;
      }
      if (hasAppHistory()) navigate(-1);
      else navigate("/issues");
      return true;
    },
    gi: go("/issues"),
    gb: go("/board"),
    gp: go("/projects"),
    ga: go("/activity"),
    gm: go("/issues?mine=true"),
    "[": adjacent(-1),
    "]": adjacent(1),
    s: property("state"),
    p: property("priority"),
    P: property("project"),
    a: property("assignee"),
    l: property("labels"),
    D: property("due"),
    O: () => addSubIssue(shell),
    ...viewActions(shell),
    i: onTargets(assignToMe),
    copyId: onTargets(copyIds),
    copyLink: onTargets(copyLinks),
    v: onIssue(() => {
      document.querySelector<HTMLButtonElement>("#issue-vote")?.click();
    }),
    e: onIssue(() => {
      document.querySelector<HTMLButtonElement>("#edit-description")?.click();
    }),
  };
}
