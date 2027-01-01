import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  type RouterHistory,
} from "@tanstack/react-router";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { useMemo, useState } from "react";
import {
  ConsoleRouteError,
  focusOnNavigate,
  hubFederatedSearch,
  routerHrefLink,
  useHubRailStatus,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import {
  Button,
  ConsoleCommandPalette,
  ConsoleShell,
  HeaderBar,
  SidebarGroup,
  SidebarItem,
  State,
  createCommandPaletteStore,
  createThemeStore,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import type {
  CaseCounts,
  Principal,
  WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { CaseDetail } from "./case-detail.tsx";
import { NewCase } from "./case-form.tsx";
import { CaseQueue, useQueue } from "./case-queue.tsx";
import { TrackerFollowupQueue } from "./tracker-followup-queue.tsx";
import { loadFailed, protectedResult, viewCount } from "./inbox-data.ts";
import {
  inboxHref,
  InboxSearchSchema,
  PRODUCT_IDS,
  PRODUCTS,
  VIEW_IDS,
  VIEWS,
  type InboxSearch,
} from "./inbox-model.ts";
import { useTRPCClient } from "./trpc.ts";

const theme = createThemeStore();
const paletteStore = createCommandPaletteStore();
const PALETTE_LABEL = "Search Support and platform";
const homeSearch = zodSearch(InboxSearchSchema.shape);

function InboxNav({
  close,
  search,
  counts,
}: {
  readonly close: (() => void) | undefined;
  readonly search: InboxSearch;
  readonly counts: CaseCounts | undefined;
}): React.JSX.Element {
  const renderLink: typeof routerHrefLink = (props) =>
    routerHrefLink({
      ...props,
      ...(close === undefined ? {} : { onClick: close }),
    });
  return (
    <>
      <SidebarGroup label="Views">
        {VIEW_IDS.map((view) => {
          const item = VIEWS[view];
          const count = viewCount(counts, view);
          return (
            <SidebarItem
              key={view}
              label={item.label}
              icon={item.icon}
              href={inboxHref({ view })}
              current={
                search.product === undefined &&
                (search.view ?? "needs-reply") === view
              }
              {...(count === undefined ? {} : { count })}
              renderLink={renderLink}
            />
          );
        })}
      </SidebarGroup>
      <SidebarGroup label="Products">
        {PRODUCT_IDS.map((product) => (
          <SidebarItem
            key={product}
            label={PRODUCTS[product].label}
            icon={PRODUCTS[product].icon}
            href={inboxHref({ view: "all", product })}
            current={search.product === product}
            renderLink={renderLink}
          />
        ))}
      </SidebarGroup>
    </>
  );
}

function inboxNav(search: InboxSearch, counts: CaseCounts | undefined) {
  return (close?: () => void) => (
    <InboxNav close={close} search={search} counts={counts} />
  );
}

function InboxShell({
  counts,
  search,
  children,
}: {
  readonly counts: CaseCounts | undefined;
  readonly search: InboxSearch;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const navigate = useNavigate();
  const rail = useHubRailStatus();
  const sections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Support views",
        items: VIEW_IDS.map((view) => ({
          id: `support:${view}`,
          label: VIEWS[view].label,
          icon: VIEWS[view].icon,
          href: inboxHref({ view }),
          run: () => {
            void navigate({ to: "/", search: { view } });
          },
        })),
      },
    ],
    [navigate],
  );

  return (
    <ConsoleShell
      app={{ label: "Support", mark: "S" }}
      currentAppId="support"
      surfaces={PLATFORM_SURFACES}
      {...(rail === undefined ? {} : { railStatus: rail })}
      navLabel="Support queues"
      nav={inboxNav(search, counts)}
      theme={theme}
      palette={{ store: paletteStore, label: PALETTE_LABEL }}
    >
      {children}
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="support"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={sections}
        fetchSearch={hubFederatedSearch}
        label={PALETTE_LABEL}
      />
    </ConsoleShell>
  );
}

function OperatorInbox({
  scope,
  search,
}: {
  readonly scope: string;
  readonly search: InboxSearch;
}): React.JSX.Element {
  const client = useTRPCClient();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [newCase, setNewCase] = useState(false);
  const counts = useQuery({
    queryKey: ["support", scope, "counts"],
    queryFn: ({ signal }) =>
      protectedResult(() => client.counts.query(undefined, { signal })),
  });
  const queue = useQueue(scope, search);
  const selected = search.case ?? Loaded.getOrElse(queue.loaded, [])[0]?.id;
  const queueHref = inboxHref({ ...search, case: undefined });
  const freshCounts =
    counts.error === null && counts.data?.kind === "data"
      ? counts.data.value
      : undefined;

  async function caseCreated(receipt: WriteReceipt): Promise<void> {
    setNewCase(false);
    await navigate({ to: "/", search: { view: "all", case: receipt.id } });
    await cache.invalidateQueries({ queryKey: ["support", scope] });
  }

  return (
    <InboxShell search={search} counts={freshCounts}>
      <main id="main" tabIndex={-1} className="support-main">
        <HeaderBar
          title="Support inbox"
          titleId="main-heading"
          actions={
            <>
              <Button
                type="button"
                aria-label="Refresh inbox"
                onClick={() => {
                  void cache.invalidateQueries({
                    queryKey: ["support", scope],
                  });
                }}
              >
                <RefreshCwIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setNewCase(true);
                }}
              >
                <PlusIcon aria-hidden="true" /> New case
              </Button>
            </>
          }
        />
        <div
          className="support-workspace"
          data-case-open={search.case === undefined ? undefined : ""}
        >
          <CaseQueue
            queue={queue}
            search={search}
            selected={selected}
            onSearch={(q) => {
              void navigate({
                to: "/",
                search: {
                  ...search,
                  case: undefined,
                  q: q === "" ? undefined : q,
                },
              });
            }}
          />
          {selected === undefined ? (
            <section className="support-detail" aria-label="Case detail">
              <State kind="empty">
                Select a case to view the conversation.
              </State>
            </section>
          ) : (
            <CaseDetail
              key={selected}
              scope={scope}
              id={selected}
              queueHref={queueHref}
              opened={search.case !== undefined}
            />
          )}
        </div>
        <NewCase
          initialProduct={search.product ?? "scout"}
          open={newCase}
          onClose={() => {
            setNewCase(false);
          }}
          onCreated={caseCreated}
        />
      </main>
    </InboxShell>
  );
}

const identityKey = ["support-identity"] as const;

function operatorScope(
  identity: QueryOutcome<Principal> | undefined,
): string | undefined {
  if (identity?.kind === "data" && identity.value.role === "operator") {
    return identity.value.id;
  }
  return undefined;
}

function SupportHome(): React.JSX.Element {
  const search = useRouteSearch(homeSearch);
  const client = useTRPCClient();
  const identity = useQuery({
    queryKey: identityKey,
    queryFn: async ({ client: cache, signal }) => {
      const next = await protectedResult(() =>
        client.whoami.query(undefined, { signal }),
      );
      const previous = cache.getQueryData<QueryOutcome<Principal>>(identityKey);
      const previousScope = operatorScope(previous);
      if (
        previousScope !== undefined &&
        !signal.aborted &&
        previousScope !== operatorScope(next)
      ) {
        cache.removeQueries({ queryKey: ["support", previousScope] });
      }
      return next;
    },
  });
  const principal = Loaded.fromQueryOutcome(identity);
  const scope = operatorScope(identity.data);
  const isTrackerFollowups = search.view === "tracker-followups";
  const title = isTrackerFollowups ? "Tracker follow-ups" : "Support inbox";
  const placeholder = (
    <InboxShell search={search} counts={undefined}>
      <main id="main" tabIndex={-1}>
        <HeaderBar title={title} titleId="main-heading" />
        <LoadingBlock
          values={{ principal }}
          fallback={<State kind="loading">Checking access…</State>}
          renderError={(errors) => (
            <State
              kind="error"
              action={
                <Button
                  onClick={() => {
                    void identity.refetch();
                  }}
                >
                  Retry
                </Button>
              }
            >
              {loadFailed(errors[0].error, "Support")}
            </State>
          )}
        >
          {() => (
            <State kind="error">The inbox requires an operator account.</State>
          )}
        </LoadingBlock>
      </main>
    </InboxShell>
  );
  return (
    <>
      <title>{title}</title>
      {scope === undefined ? (
        placeholder
      ) : isTrackerFollowups ? (
        <InboxShell search={search} counts={undefined}>
          <TrackerFollowupQueue
            key={scope}
            scope={scope}
            queryQueue={client.trackerFollowupQueue.query}
          />
        </InboxShell>
      ) : (
        <OperatorInbox key={scope} scope={scope} search={search} />
      )}
    </>
  );
}

const rootRoute = createRootRoute();
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: homeSearch,
  component: SupportHome,
});
const routeTree = rootRoute.addChildren([homeRoute]);

export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router, (event) => {
    const next = homeSearch(event.toLocation.search);
    const previous = homeSearch(event.fromLocation?.search ?? {});
    if (next.case !== previous.case) {
      return next.case === undefined
        ? ["#main-heading"]
        : ["#support-case-start", "#main-heading"];
    }
    return event.pathChanged ||
      (next.view === "tracker-followups") !==
        (previous.view === "tracker-followups")
      ? ["#main-heading"]
      : [];
  });
  return router;
}
