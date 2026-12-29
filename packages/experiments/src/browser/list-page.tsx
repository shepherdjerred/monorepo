import {
  HeaderBar,
  SearchField,
  Section,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useDeferredValue } from "react";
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
import {
  EXPERIMENTS_PATH,
  NEW_EXPERIMENT_PATH,
  ExperimentLoadError,
  ExperimentRefreshWarning,
  ExperimentStatus,
  ReviewDate,
  experimentPath,
  experimentRef,
} from "./presentation.tsx";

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
  return (
    <div
      className="ui-table-scroll"
      role="region"
      aria-label="Experiment list"
      tabIndex={0}
    >
      <table className="ui-table" data-stack>
        <thead>
          <tr>
            <th scope="col">Experiment</th>
            <th scope="col">Owner</th>
            <th scope="col">Status</th>
            <th scope="col">Review date</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <th scope="row" data-label="Experiment">
                <RouterLink href={experimentPath(experimentRef(item))}>
                  {item.identifier !== undefined && (
                    <span className="experiments-id ui-mono ui-muted">
                      {item.identifier}
                    </span>
                  )}
                  {item.title}
                </RouterLink>
              </th>
              <td data-label="Owner">{item.owner}</td>
              <td data-label="Status">
                <ExperimentStatus item={item} />
              </td>
              <td data-label="Review date">
                <ReviewDate date={item.reviewDate} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
