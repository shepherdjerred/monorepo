import { Outlet, type RouterHistory } from "@tanstack/react-router";
import {
  BackLink,
  FigureStrip,
  FilterBar,
  Section,
  Select,
  State,
  type Figure,
  type PickerOptions,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagsExceptionMetadata } from "@shepherdjerred/feature-flags/flags-wire.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useDeployments, useDocument } from "./api.ts";
import { DeploymentHeading } from "./deployment-heading.tsx";
import { Editor } from "./editor.tsx";
import { FlagTable } from "./flag-table.tsx";
import {
  useArchive,
  useFlagExceptions,
  useFlagMetadata,
} from "./management-api.ts";
import {
  deploymentPath,
  filterFlags,
  flagState,
  pageTitle,
  splitDeploymentId,
} from "./model.ts";
import { viewOf, viewTitle } from "./nav.ts";
import { FlagsPalette } from "./palette.tsx";
import { FlagsReadFailure, FlagsRefreshNotice } from "./query-state.tsx";
import {
  createFlagsRouter,
  useDeploymentRoute,
  useDeploymentSearch,
  usePathname,
  useSearchText,
  useUpdateSearch,
} from "./router.tsx";
import { FlagsShell, renderRouterLink } from "./shell.tsx";
import { ThemeContext } from "./theme-context.ts";
import { ArchivePage, archivedCount } from "./views/archive-page.tsx";
import { ComparePage } from "./views/compare-page.tsx";
import { itemCount, totalCounts } from "./views/drift-model.ts";
import { DriftPage } from "./views/drift-page.tsx";
import { descriptionsOf, exceptionsOf } from "./views/flag-meta.tsx";
import { HomePage } from "./views/home-page.tsx";
import {
  EXCEPTION_STATUS_LABEL,
  EXCEPTION_STATUS_ORDER,
  actionableCount,
  deploymentSearchSuffix,
  exceptionSearchText,
  isActionableException,
  matchesDeploymentStatusFilter,
  parseDeploymentStatusFilter,
  type DeploymentStatusFilter,
} from "./views/review-model.ts";
import { ReviewPage } from "./views/review-page.tsx";
import { useDrift } from "./views/views-api.ts";

/** The navigation, the palette and the tab title around every page. */
function Shell({ theme }: { theme: ThemeStore }) {
  const route = useDeploymentRoute();
  const view = viewOf(usePathname());
  const deployments = Loaded.fromQuery(useDeployments());
  const deployed = Loaded.getOrElse(deployments, undefined);
  const driftCount = Loaded.getOrElse(
    Loaded.map(Loaded.fromQuery(useDrift()), (drift) =>
      itemCount(totalCounts(drift.deployments)),
    ),
    undefined,
  );
  const reviewCount = Loaded.getOrElse(
    Loaded.map(Loaded.fromQuery(useFlagExceptions()), (exceptions) =>
      actionableCount(exceptions.items),
    ),
    undefined,
  );
  const retiredCount = Loaded.getOrElse(
    Loaded.map(Loaded.fromQuery(useArchive()), archivedCount),
    undefined,
  );
  const ids = deployed?.map((deployment) => deployment.id);
  const counts = new Map(
    (deployed ?? []).map(
      (deployment) => [deployment.id, deployment.flagCount] as const,
    ),
  );
  const title = view === undefined ? pageTitle(route) : viewTitle(view);
  const navigation = {
    ids,
    counts,
    route,
    view,
    driftCount,
    reviewCount,
    archivedCount: retiredCount,
    status:
      deployments.status === "loading" ? "Loading deployments…" : undefined,
    failure:
      deployments.status === "error" || deployments.status === "degraded"
        ? Loaded.messageOf(deployments.errors[0].error)
        : undefined,
  };

  return (
    <>
      <title>{title}</title>
      <FlagsShell {...navigation} theme={theme}>
        <Outlet />
      </FlagsShell>
      <FlagsPalette theme={theme} />
    </>
  );
}

function DeploymentPage() {
  const route = useDeploymentRoute();
  if (route === undefined)
    throw new Error("the deployment page needs :catalog and :stage");
  return (
    <Deployment
      catalog={route.catalog}
      stage={route.stage}
      flagKey={route.key}
    />
  );
}

/** The deployment's flag counts by state, as the figure strip shows them. */
function flagFigures(flags: readonly FlagValue[]): Figure[] {
  const count = (kind: string): number =>
    flags.filter((flag) => flagState(flag).kind === kind).length;
  return [
    { label: "Flags", value: flags.length },
    { label: "On", value: count("on") },
    { label: "Off", value: count("off") },
    { label: "Targeted", value: count("targeted") },
    { label: "Variants", value: count("variant") },
  ];
}

function flagSearchHaystack(
  description: string | undefined,
  exception: FlagsExceptionMetadata | undefined,
): string | undefined {
  const parts = [
    description,
    exception === undefined ? undefined : exceptionSearchText(exception),
  ].filter((part): boolean => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join(" ");
}

function deploymentStatusOptions(
  flags: readonly FlagValue[],
  exceptions: ReadonlyMap<string, FlagsExceptionMetadata>,
  selected: DeploymentStatusFilter,
): PickerOptions {
  const matched = flags.flatMap((flag) => {
    const exception = exceptions.get(flag.key);
    return exception === undefined ? [] : [exception];
  });
  const actionable = matched.filter((exception) =>
    isActionableException(exception),
  ).length;
  const byStatus = EXCEPTION_STATUS_ORDER.flatMap((status) => {
    const count = matched.filter(
      (exception) => exception.status === status,
    ).length;
    return selected === status || count > 0
      ? [
          {
            value: status,
            label: EXCEPTION_STATUS_LABEL[status],
            detail: String(count),
          },
        ]
      : [];
  });
  return [
    { value: "all", label: "All flags", detail: String(flags.length) },
    {
      value: "with_exception",
      label: "With exception",
      detail: String(matched.length),
    },
    { value: "actionable", label: "Actionable", detail: String(actionable) },
    ...(byStatus.length === 0
      ? []
      : [{ label: "Lifecycle status", options: byStatus }]),
  ];
}

function Deployment({
  catalog,
  stage,
  flagKey,
}: {
  catalog: string;
  stage: string;
  flagKey: string | undefined;
}) {
  const documentQuery = useDocument(catalog, stage);
  const metadataFlags = Loaded.getOrElse(
    Loaded.fromQuery(useFlagMetadata(catalog, stage)),
    undefined,
  )?.flags;
  const descriptions = descriptionsOf(metadataFlags);
  const exceptions = exceptionsOf(metadataFlags);
  const searchState = useDeploymentSearch();
  const updateSearch = useUpdateSearch();
  const [query, search] = useSearchText("q", searchState.q ?? "");
  const statusFilter = parseDeploymentStatusFilter(searchState.status);
  const backTo = `${deploymentPath(catalog, stage)}${deploymentSearchSuffix(query, statusFilter)}`;
  const lead =
    flagKey === undefined ? undefined : (
      <BackLink
        href={backTo}
        label="All flags"
        renderLink={renderRouterLink(undefined)}
      />
    );
  function setStatusFilter(next: string): void {
    const parsed = parseDeploymentStatusFilter(next);
    updateSearch(
      { status: parsed === "all" ? undefined : parsed },
      { replace: true },
    );
  }
  return (
    <LoadingBlock
      values={{ document: Loaded.fromQuery(documentQuery) }}
      fallback={
        <main id="main" className="fl-deployment">
          <DeploymentHeading catalog={catalog} stage={stage} lead={lead} />
          <State kind="loading">Loading flags…</State>
        </main>
      }
      renderError={(errors) => (
        <main id="main" className="fl-deployment">
          <DeploymentHeading catalog={catalog} stage={stage} lead={lead} />
          <FlagsReadFailure
            label="Flags failed to load."
            errors={errors}
            onRetry={() => {
              void documentQuery.refetch();
            }}
          />
        </main>
      )}
    >
      {({ document }, meta) => {
        // While the next deployment loads, the previous table stays on screen,
        // inert, and its links still point at the deployment it lists.
        const loading = documentQuery.isPlaceholderData;
        const listed = loading
          ? splitDeploymentId(document.id)
          : { catalog, stage };
        const flags = document.flags;
        const byStatus = flags.filter((flag) =>
          matchesDeploymentStatusFilter(exceptions.get(flag.key), statusFilter),
        );
        const shown = filterFlags(byStatus, query, (flag) =>
          flagSearchHaystack(
            descriptions.get(flag.key),
            exceptions.get(flag.key),
          ),
        );
        const showStatusSelect = exceptions.size > 0 || statusFilter !== "all";

        return (
          <main id="main" className="fl-deployment">
            <DeploymentHeading
              catalog={catalog}
              stage={stage}
              lead={lead}
              revision={loading ? undefined : document.revision}
            />
            {meta.errors.length > 0 && <FlagsRefreshNotice />}
            <FigureStrip label="Flag states" figures={flagFigures(flags)} />
            <div
              className="fl-body"
              data-flag={flagKey === undefined ? undefined : ""}
              aria-busy={loading ? true : undefined}
            >
              <div className="fl-list" inert={loading}>
                <Section title="Flags">
                  <FilterBar
                    search={{
                      label: "Search",
                      value: query,
                      placeholder: "Filter flags by key or description",
                      onChange: search,
                    }}
                    filters={
                      showStatusSelect ? (
                        <Select
                          label="Lifecycle status"
                          value={statusFilter}
                          onValueChange={setStatusFilter}
                          options={deploymentStatusOptions(
                            flags,
                            exceptions,
                            statusFilter,
                          )}
                        />
                      ) : undefined
                    }
                    count={{
                      shown: shown.length,
                      total: flags.length,
                      noun: { one: "flag", other: "flags" },
                    }}
                  />
                  {shown.length === 0 ? (
                    <State kind="empty">
                      {query.trim().length > 0
                        ? `No flags match “${query.trim()}”.`
                        : "No flags match the selected status."}
                    </State>
                  ) : (
                    <FlagTable
                      catalog={listed.catalog}
                      stage={listed.stage}
                      flags={shown}
                      descriptions={descriptions}
                      exceptions={exceptions}
                      selectedKey={loading ? undefined : flagKey}
                      query={query}
                      statusFilter={statusFilter}
                    />
                  )}
                </Section>
              </div>
              <div className="fl-detail">
                {flagKey === undefined ? (
                  <State kind="empty">Select a flag.</State>
                ) : loading ? (
                  <State kind="loading">Loading flag…</State>
                ) : (
                  <Editor
                    key={`${catalog}/${stage}/${flagKey}`}
                    catalog={catalog}
                    stage={stage}
                    flagKey={flagKey}
                    document={document}
                  />
                )}
              </div>
            </div>
          </main>
        );
      }}
    </LoadingBlock>
  );
}

/**
 * The app's router: the shell around every page, with client-side routes so
 * links navigate without reloading the page.
 */
export function createFlagsAppRouter(
  theme: ThemeStore,
  history?: RouterHistory,
) {
  return createFlagsRouter(
    {
      shell: () => (
        <ThemeContext value={theme}>
          <Shell theme={theme} />
        </ThemeContext>
      ),
      home: () => <HomePage />,
      compare: () => <ComparePage />,
      drift: () => <DriftPage />,
      review: () => <ReviewPage />,
      archive: () => <ArchivePage />,
      deployment: () => <DeploymentPage />,
    },
    history,
  );
}
