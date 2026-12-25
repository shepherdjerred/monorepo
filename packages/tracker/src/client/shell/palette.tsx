import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { History, MessagesSquare, Search } from "lucide-react";
import {
  fetchHubFederatedSearch,
  type HubFederatedSearchItem,
} from "@shepherdjerred/console-client";
import {
  buildCrossOriginHref,
  CommandPalette,
  CommandPaletteSearch,
  hostDisplayName,
  resolvePlatformIcon,
  type CommandPaletteItem,
  type CommandPaletteSection,
  type OperatorConsoleSurface,
} from "@shepherdjerred/console-ui";
import { useSwitcherConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import { useTRPC, type BootstrapData } from "#client/data/api.ts";
import type { IssuePrefill } from "#client/issues/issue-form.tsx";
import { StateIcon } from "#client/ui/icons.tsx";
import { rootEntries } from "./palette-commands.tsx";
import { matchesEntry, rankEntries } from "./palette-rank.ts";
import type { PaletteEntry, PaletteStep } from "./palette-steps.tsx";
import { paletteStore } from "./palette-store.ts";
import { recentIssues } from "./recent-issues.ts";
import type { Targets } from "./shell-actions.ts";
import type { SavedView } from "#client/saved-views/view-params.ts";

type IssueResult = {
  id: string;
  identifier: string;
  title: string;
  subtitle?: string;
  state?: { type: BootstrapData["states"][number]["type"]; color: string };
};

type ForumResult = {
  id: string;
  identifier: string;
  title: string;
  searchSnippet?: string;
};

/** A palette row and what choosing it does. */
type Option = CommandPaletteItem &
  (
    | { kind: "issue"; identifier: string }
    | { kind: "forum"; identifier: string }
    | { kind: "external"; href: string }
    | { kind: "entry"; entry: PaletteEntry }
  );

/** Issues to offer: search results while typing, else the recent ones. */
function offeredIssues(
  step: PaletteStep | undefined,
  searching: boolean,
  found: readonly IssueResult[] | undefined,
): readonly IssueResult[] {
  if (step !== undefined) {
    const exclude = step.issues?.exclude;
    return exclude === undefined || !searching
      ? []
      : (found ?? []).filter(({ identifier }) => !exclude.includes(identifier));
  }
  return searching
    ? (found ?? [])
    : recentIssues
        .read()
        .map((recent) => ({ ...recent, id: recent.identifier }));
}

function subjectOf(targets: Targets | undefined) {
  if (targets === undefined) {
    return;
  }
  const [only, ...rest] = targets.identifiers;
  return rest.length === 0
    ? only
    : `${String(targets.identifiers.length)} issues`;
}

function usePaletteQueries(
  query: string,
  step: PaletteStep | undefined,
  forumEnabled: boolean,
) {
  const trpc = useTRPC();
  const trimmed = query.trim();
  const searching =
    (step === undefined || step.issues !== undefined) && trimmed.length > 0;
  const searchForum = searching && step === undefined && forumEnabled;
  const results = useQuery(
    trpc.search.query.queryOptions({ query }, { enabled: searching }),
  );
  const forumResults = useQuery(
    trpc.forum.search.queryOptions(
      { query: trimmed, limit: 6 },
      { enabled: searchForum },
    ),
  );
  const hubResults = useQuery({
    queryKey: ["hub-federated-search", trimmed],
    queryFn: async ({ signal }) => {
      const response = await fetchHubFederatedSearch(trimmed, { signal });
      return response.results;
    },
    enabled: searching && step === undefined,
    retry: false,
  });
  return {
    searching,
    issues: offeredIssues(step, searching, results.data?.items),
    forumThreads: searchForum ? (forumResults.data?.items ?? []) : [],
    federated:
      searching && step === undefined
        ? (hubResults.data ?? []).filter(
            (item) => item.category !== "Tracker" && item.category !== "Forum",
          )
        : [],
    error: results.error ?? forumResults.error,
    fetching: results.isFetching || forumResults.isFetching,
  };
}

function platformSwitcherSections(
  query: string,
  switcherConsoles: readonly OperatorConsoleSurface[],
): CommandPaletteSection<Option>[] {
  const needle = query.trim().toLowerCase();
  const returnTo =
    "location" in globalThis
      ? `${globalThis.location.pathname}${globalThis.location.search}`
      : "/";
  const matches = (text: string) =>
    needle === "" || text.toLowerCase().includes(needle);
  const consoles: Option[] = switcherConsoles
    .filter((entry) =>
      matches(`${entry.label} ${entry.id} ${entry.mark} console`),
    )
    .map((entry) => ({
      kind: "external",
      id: `console:${entry.id}`,
      label: entry.label,
      detail: hostDisplayName(entry.host),
      icon: resolvePlatformIcon(entry.icon),
      checked: entry.id === "tracker",
      href:
        entry.id === "tracker"
          ? entry.host
          : buildCrossOriginHref({
              targetHost: entry.host,
              fromAppId: "tracker",
              returnTo,
            }),
    }));
  const hubHost =
    PLATFORM_SURFACES.operatorConsoles.find((entry) => entry.id === "hub")
      ?.host ?? "https://hub.tailnet-1a49.ts.net";
  const hubModules: Option[] = PLATFORM_SURFACES.hubModules
    .filter(
      (module) =>
        module.id !== "core" &&
        matches(`hub ${module.label} ${module.id} ${module.path}`),
    )
    .map((module) => ({
      kind: "external",
      id: `hub-module:${module.id}`,
      label: `Hub · ${module.label}`,
      detail: module.path,
      icon: resolvePlatformIcon(module.icon),
      href: buildCrossOriginHref({
        targetHost: hubHost,
        path: module.path,
        fromAppId: "tracker",
        returnTo,
      }),
    }));
  return [
    ...(consoles.length === 0
      ? []
      : [{ heading: "Switch console", items: consoles }]),
    ...(hubModules.length === 0
      ? []
      : [{ heading: "Hub modules", items: hubModules }]),
  ];
}

function federatedSections(
  items: readonly HubFederatedSearchItem[],
): CommandPaletteSection<Option>[] {
  const groups = new Map<string, Option[]>();
  for (const item of items) {
    const bucket = groups.get(item.category) ?? [];
    bucket.push({
      kind: "external",
      id: `federated:${item.category}:${item.id}`,
      label: item.label,
      href: item.href,
      icon: item.icon === undefined ? Search : resolvePlatformIcon(item.icon),
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      ...(item.description === undefined
        ? {}
        : { description: item.description }),
    });
    groups.set(item.category, bucket);
  }
  return [...groups.entries()].map(([heading, grouped]) => ({
    heading,
    items: grouped,
  }));
}

/** Consecutive entries of one section share a heading. */
function entrySections(
  entries: readonly PaletteEntry[],
): CommandPaletteSection<Option>[] {
  const sections: { heading: string; items: Option[] }[] = [];
  for (const entry of entries) {
    const item: Option = {
      kind: "entry",
      entry,
      id: entry.id,
      label: entry.label,
      icon: entry.icon,
      ...(entry.checked === undefined ? {} : { checked: entry.checked }),
      ...(entry.hint === undefined ? {} : { hint: entry.hint }),
    };
    const last = sections.at(-1);
    if (last?.heading === entry.section) {
      last.items.push(item);
    } else {
      sections.push({ heading: entry.section, items: [item] });
    }
  }
  return sections;
}

/**
 * An issue to open, or to pick inside a step. An issue to open links to its
 * page, so ⌘ or Ctrl click opens it in a new tab.
 */
function issueOption(issue: IssueResult, opens: boolean): Option {
  return {
    kind: "issue",
    identifier: issue.identifier,
    id: `issue:${issue.id}`,
    ...(opens ? { href: `/issues/${issue.identifier}` } : {}),
    label: issue.title,
    detail: issue.identifier,
    icon:
      issue.state === undefined ? (
        History
      ) : (
        <StateIcon type={issue.state.type} color={issue.state.color} />
      ),
    ...(issue.subtitle === undefined || issue.subtitle === ""
      ? {}
      : { description: issue.subtitle }),
  };
}

function forumOption(thread: ForumResult): Option {
  return {
    kind: "forum",
    identifier: thread.identifier,
    id: `forum:${thread.id}`,
    href: `/forum/${thread.identifier}`,
    label: thread.title,
    detail: thread.identifier,
    icon: MessagesSquare,
    ...(thread.searchSnippet === undefined || thread.searchSnippet === ""
      ? {}
      : { description: thread.searchSnippet }),
  };
}

type PaletteProps = {
  navigate: (to: string) => void;
  create: (prefill?: IssuePrefill) => void;
  action: (key: string) => void;
  bootstrap: BootstrapData;
  targets: Targets | undefined;
  prefill: IssuePrefill;
  views: readonly SavedView[];
  teamKey: string;
};

/**
 * The palette's body: it mounts with each opening, so the query and steps
 * start fresh. Commands the query names lead, then issue and forum
 * results, then weaker command matches.
 */
function PaletteSearch(props: PaletteProps) {
  const { bootstrap, navigate, targets } = props;
  const [query, setQuery] = useState("");
  const [steps, setSteps] = useState<readonly PaletteStep[]>([]);
  const [, setVersion] = useState(0);
  const step = steps.at(-1);
  const consoles = useSwitcherConsoles(PLATFORM_SURFACES);
  const { searching, issues, forumThreads, federated, error, fetching } =
    usePaletteQueries(query, step, bootstrap.forumEnabled);
  const entries = (
    step === undefined ? rootEntries(props) : step.entries(query)
  ).filter((entry) => entry.always === true || matchesEntry(entry, query));
  const { leading, trailing } = rankEntries(entries, query);
  const sections: CommandPaletteSection<Option>[] = [
    ...entrySections(leading),
    ...(issues.length === 0
      ? []
      : [
          {
            heading: searching ? "Issues" : "Recent issues",
            items: issues.map((issue) =>
              issueOption(issue, step?.issues === undefined),
            ),
          },
        ]),
    ...(forumThreads.length === 0
      ? []
      : [
          {
            heading: "Forum threads",
            items: forumThreads.map((thread) => forumOption(thread)),
          },
        ]),
    ...entrySections(trailing),
    ...(step === undefined ? federatedSections(federated) : []),
    ...(step === undefined ? platformSwitcherSections(query, consoles) : []),
  ];
  const count = sections.reduce(
    (total, section) => total + section.items.length,
    0,
  );
  const subject = subjectOf(targets);
  function enter(next: readonly PaletteStep[]) {
    setSteps(next);
    setQuery("");
  }
  return (
    <CommandPaletteSearch<Option>
      store={paletteStore}
      label="Search issues and commands"
      placeholder={step?.placeholder ?? "Search issues, or type a command…"}
      query={query}
      onQueryChange={setQuery}
      sections={sections}
      status={
        error === null
          ? count === 0 && !fetching
            ? "No results. Try an identifier or a different phrase."
            : undefined
          : error.message
      }
      breadcrumb={
        step === undefined
          ? []
          : [...(subject === undefined ? [] : [subject]), step.title]
      }
      listKey={steps.map(({ id }) => id).join(" ")}
      onBack={() => {
        enter(steps.slice(0, -1));
      }}
      keepOpen={(option) =>
        option.kind === "entry" &&
        (option.entry.step !== undefined || option.entry.stay === true)
      }
      onSelect={(option) => {
        if (option.kind === "issue") {
          if (step?.issues === undefined) {
            navigate(`/issues/${option.identifier}`);
          } else {
            step.issues.pick(option.identifier);
          }
          return;
        }
        if (option.kind === "forum") {
          navigate(`/forum/${option.identifier}`);
          return;
        }
        if (option.kind === "external") {
          if ("location" in globalThis) globalThis.location.assign(option.href);
          return;
        }
        const { entry } = option;
        if (entry.step !== undefined) {
          enter([...steps, entry.step]);
          return;
        }
        entry.run?.();
        // A `stay` command changes what the rows show, e.g. a check.
        if (entry.stay === true) {
          setVersion((version) => version + 1);
        }
      }}
    />
  );
}

/** Search and commands, on console-ui's palette (⌘K). */
export function Palette(props: PaletteProps) {
  return (
    <CommandPalette store={paletteStore} label="Search and commands">
      <PaletteSearch {...props} />
    </CommandPalette>
  );
}
