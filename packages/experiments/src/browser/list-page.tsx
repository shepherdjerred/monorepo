import {
  ContextMenu,
  DataTable,
  HeaderBar,
  MenuItem,
  MenuSeparator,
  SearchField,
  Section,
  State,
  Tabs,
  toast,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  CopyIcon,
  ExternalLinkIcon,
  PlusIcon,
  TerminalIcon,
} from "lucide-react";
import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  RouterLink,
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";

import type { ExperimentSummary } from "@shepherdjerred/experiments/contract";
import {
  experimentListQuery,
  useExperimentsApi,
  type ExperimentView,
} from "./api.ts";
import { experimentsListSearch } from "./search.ts";
import { experimentShortcuts } from "./shortcuts.ts";
import {
  EXPERIMENTS_PATH,
  NEW_EXPERIMENT_PATH,
  EvidenceSummary,
  ExperimentLoadError,
  ExperimentRefreshWarning,
  ExperimentStatus,
  ReviewDate,
  experimentPath,
  experimentRef,
  experimentStatusLabel,
} from "./presentation.tsx";

async function copyTextWithToast(text: string, label: string): Promise<void> {
  if (!("clipboard" in globalThis.navigator)) {
    toast.error(`Clipboard unavailable — could not copy ${label}.`);
    return;
  }
  try {
    await globalThis.navigator.clipboard.writeText(text);
    toast.notify(`Copied ${label}`);
  } catch {
    toast.error(`Failed to copy ${label}.`);
  }
}

function ExperimentRowContextMenu({
  rows,
  onOpen,
  children,
}: {
  readonly rows: readonly ExperimentSummary[];
  readonly onOpen: (item: ExperimentSummary) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const selected =
    selectedId === null
      ? undefined
      : rows.find((item) => item.id === selectedId);
  const ref = selected === undefined ? "" : experimentRef(selected);

  return (
    <div
      ref={containerRef}
      onKeyDownCapture={(event) => {
        experimentShortcuts.retargetRowContextMenu(event, containerRef.current);
      }}
    >
      <ContextMenu
        label={
          selected === undefined
            ? "Experiment actions"
            : `Actions for ${selected.title}`
        }
        targets="tr[data-key]"
        onOpenChange={(open, { target }) => {
          setSelectedId(
            open
              ? experimentShortcuts.resolveRowKey(target, containerRef.current)
              : null,
          );
        }}
        menu={
          selected === undefined ? null : (
            <>
              <MenuItem
                icon={ExternalLinkIcon}
                onSelect={() => {
                  onOpen(selected);
                }}
              >
                Open experiment
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  void copyTextWithToast(
                    ref,
                    selected.identifier ?? "experiment ID",
                  );
                }}
              >
                {selected.identifier === undefined
                  ? "Copy experiment ID"
                  : `Copy ${selected.identifier}`}
              </MenuItem>
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  const command = experimentShortcuts.showCommand(selected);
                  void copyTextWithToast(command, command);
                }}
              >
                {`Copy toolkit experiments show ${ref}`}
              </MenuItem>
            </>
          )
        }
      >
        {children}
      </ContextMenu>
    </div>
  );
}

const VIEWS: readonly { value: ExperimentView; label: string }[] = [
  { value: "all", label: "All" },
  { value: "due", label: "Due for review" },
  { value: "running", label: "Running" },
  { value: "drafts", label: "Drafts" },
  { value: "decided", label: "Decided" },
  { value: "discarded", label: "Discarded" },
];

function ExperimentTable({
  items,
}: {
  readonly items: readonly ExperimentSummary[];
}) {
  const navigate = useNavigate();
  const openExperiment = useCallback(
    (item: ExperimentSummary) => {
      void navigate({ href: experimentPath(experimentRef(item)) });
    },
    [navigate],
  );

  const columns = useMemo<readonly DataTableColumn<ExperimentSummary>[]>(
    () => [
      {
        key: "experiment",
        header: "Experiment",
        isRowHeader: true,
        fill: true,
        render: (item) => (
          <RouterLink href={experimentPath(experimentRef(item))}>
            {item.identifier !== undefined && (
              <span className="experiments-id ui-mono ui-muted">
                {item.identifier}
              </span>
            )}
            {item.title}
          </RouterLink>
        ),
        sortValue: (item) => item.title,
        exportValue: (item) =>
          item.identifier === undefined
            ? item.title
            : `${item.identifier} ${item.title}`,
      },
      {
        key: "owner",
        header: "Owner",
        render: (item) => item.owner,
        sortValue: (item) => item.owner,
        exportValue: (item) => item.owner,
      },
      {
        key: "status",
        header: "Status",
        render: (item) => <ExperimentStatus item={item} />,
        sortValue: (item) => experimentStatusLabel(item),
        exportValue: (item) => experimentStatusLabel(item),
      },
      {
        key: "evidence",
        header: "Evidence",
        render: (item) => <EvidenceSummary item={item} />,
        sortValue: (item) => item.evidenceCount,
        exportValue: (item) =>
          item.lastEvidenceAt === null
            ? String(item.evidenceCount)
            : `${String(item.evidenceCount)} (${item.lastEvidenceAt})`,
      },
      {
        key: "reviewDate",
        header: "Review date",
        render: (item) => <ReviewDate date={item.reviewDate} />,
        sortValue: (item) => item.reviewDate ?? "",
        exportValue: (item) => item.reviewDate ?? "",
      },
    ],
    [],
  );

  return (
    <ExperimentRowContextMenu rows={items} onOpen={openExperiment}>
      <DataTable
        caption="Experiment list"
        hideCaption
        rows={items}
        rowKey={(item) => item.id}
        rowLabel={(item) => item.title}
        columns={columns}
        keyboardNavigation
        onRowOpen={openExperiment}
        exportFilename="experiments"
        initialCap={Number.POSITIVE_INFINITY}
        stack
      />
    </ExperimentRowContextMenu>
  );
}

export function ExperimentsListPage({ api }: { readonly api: string }) {
  const params = useRouteSearch(experimentsListSearch);
  const update = useSearchUpdate();
  const view: ExperimentView = params.view ?? "all";
  const query = params.q ?? "";
  const search = useDeferredValue(query.trim());
  const listQuery = useQuery(
    experimentListQuery(useExperimentsApi(api), view, search),
  );
  const list = Loaded.fromQueryOutcome(listQuery);
  const canCreate = list.status === "done" || list.status === "degraded";

  function retry(): void {
    void listQuery.refetch();
  }

  function changeParam(
    name: "view" | "q",
    value: string,
    replace = false,
  ): void {
    update(
      {
        [name]:
          value === "" || (name === "view" && value === "all")
            ? undefined
            : value,
      },
      { replace },
    );
  }

  return (
    <main id="main" className="experiments-page">
      <HeaderBar
        titleId="main-heading"
        title="Experiments"
        actions={
          canCreate ? (
            <RouterLink
              className="ui-btn"
              data-variant="primary"
              href={NEW_EXPERIMENT_PATH}
            >
              <PlusIcon aria-hidden="true" /> New experiment
            </RouterLink>
          ) : undefined
        }
      />
      <Section title="Results">
        <search className="ui-toolbar">
          <Tabs
            label="Experiment status"
            value={view}
            options={VIEWS}
            onChange={(next) => {
              changeParam("view", next);
            }}
          />
          <form
            action={EXPERIMENTS_PATH}
            method="get"
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <SearchField
              name="q"
              label="Search experiments"
              placeholder="Search experiments"
              value={query}
              maxLength={200}
              onChange={(event) => {
                changeParam("q", event.currentTarget.value, true);
              }}
            />
          </form>
        </search>
        <LoadingBlock
          values={{ list }}
          fallback={<State kind="loading">Loading experiments…</State>}
          renderError={(errors) => (
            <ExperimentLoadError
              errors={errors}
              fetching={list.fetching}
              retry={retry}
            />
          )}
        >
          {({ list: { items } }, meta) => (
            <>
              <ExperimentRefreshWarning
                errors={meta.errors}
                fetching={meta.fetching}
                retry={retry}
              />
              {items.length === 0 ? (
                <State kind="empty">No experiments match this view.</State>
              ) : (
                <ExperimentTable items={items} />
              )}
            </>
          )}
        </LoadingBlock>
      </Section>
    </main>
  );
}
