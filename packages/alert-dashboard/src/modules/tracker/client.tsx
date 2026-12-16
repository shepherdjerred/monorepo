import { Temporal } from "@js-temporal/polyfill";
import {
  Banner,
  Button,
  ButtonLink,
  Chip,
  Section,
  State,
  Tabs,
  buildCrossOriginHref,
} from "@shepherdjerred/console-ui";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { ExternalLinkIcon, ListTodoIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import type { ClientModule } from "#client/platform/module.ts";
import { dedupeAssigneeActors } from "./assignee-options.ts";
import {
  PRIORITY_OPTIONS,
  trackerIssueHref,
  trackerTrpcClient,
} from "./quick-create-dialog.tsx";
import { openQuickCreateIssue } from "./store.ts";
import "./tracker.css";

type TeamFilter = "all" | "SJ" | "AI";

const TrpcConflictDataSchema = z.object({
  code: z.string().optional(),
  httpStatus: z.number().optional(),
});

const SnapshotFallbackSchema = z.object({
  generatedAt: z.string(),
  sections: z.array(
    z.object({
      metrics: z.array(
        z.object({
          id: z.string(),
          source: z.string(),
          label: z.string(),
          value: z.union([z.number(), z.string(), z.null()]),
        }),
      ),
      signals: z.array(
        z.object({
          source: z.string(),
          title: z.string(),
        }),
      ),
    }),
  ),
});

function isConflictError(error: unknown): boolean {
  if (error instanceof TRPCClientError) {
    const parsed = TrpcConflictDataSchema.safeParse(error.data);
    return (
      parsed.success &&
      (parsed.data.code === "CONFLICT" || parsed.data.httpStatus === 409)
    );
  }
  return false;
}

function formatAgeMinutes(iso: string): string {
  try {
    const diffMs = Math.max(
      0,
      Temporal.Now.instant().epochMilliseconds -
        Temporal.Instant.from(iso).epochMilliseconds,
    );
    const mins = Math.round(diffMs / 60_000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${String(mins)}m ago`;
    const hours = Math.round(mins / 60);
    return `${String(hours)}h ago`;
  } catch {
    return "recently";
  }
}

function trackerHomeHref(): string {
  return buildCrossOriginHref({
    targetHost: APP_HOSTS.tracker,
    path: "/",
    fromAppId: "hub",
    returnTo: "/",
  });
}

function DegradedTrackerFallback(): React.JSX.Element {
  const snapshot = useQuery({
    queryKey: ["tracker-fallback-snapshot"],
    queryFn: async ({ signal }) => {
      const response = await globalThis.fetch("/api/v1/ops/snapshot", {
        headers: { accept: "application/json" },
        signal,
      });
      if (!response.ok) return null;
      const parsed = SnapshotFallbackSchema.safeParse(await response.json());
      return parsed.success ? parsed.data : null;
    },
    retry: false,
  });

  const data = snapshot.data ?? null;
  const ageLabel =
    data === null ? "recently" : formatAgeMinutes(data.generatedAt);
  const trackerMetrics =
    data?.sections
      .flatMap((section) => section.metrics)
      .filter((metric) => metric.source === "tracker") ?? [];
  const trackerSignals =
    data?.sections
      .flatMap((section) => section.signals)
      .filter((signal) => signal.source === "tracker") ?? [];

  return (
    <>
      <div className="trk-banner-wrap">
        <Banner severity="warning">
          Tracker live actions unavailable — showing snapshot from {ageLabel}
        </Banner>
      </div>
      <div className="trk-snapshot-summary">
        <span>
          {trackerMetrics.length > 0
            ? trackerMetrics
                .map((m) => `${m.label}: ${String(m.value ?? "—")}`)
                .join(" · ")
            : `${String(trackerSignals.length)} Tracker signal${trackerSignals.length === 1 ? "" : "s"} in last snapshot.`}
        </span>
        <ButtonLink href={trackerHomeHref()}>
          Open in Tracker
          <ExternalLinkIcon aria-hidden="true" />
        </ButtonLink>
      </div>
    </>
  );
}

/**
 * Actionable Tracker Triage card rendered on Hub Home with inline status,
 * priority, and assignee controls, conflict handling (409), quick create, and
 * clean degraded snapshot fallback when Tracker is unreachable.
 */
export function TrackerHomeCard(): React.JSX.Element {
  const queryClient = useQueryClient();
  const [teamFilter, setTeamFilter] = useState<TeamFilter>("all");
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);

  const bootstrap = useQuery({
    queryKey: ["tracker-bootstrap"],
    queryFn: () => trackerTrpcClient.meta.bootstrap.query(),
    retry: false,
    staleTime: 60_000,
  });

  const triageQueue = useQuery({
    queryKey: ["tracker-triage", teamFilter],
    queryFn: () =>
      trackerTrpcClient.issues.triageQueue.query({
        teamKeys: teamFilter === "all" ? ["SJ", "AI"] : [teamFilter],
        limit: 20,
      }),
    retry: false,
  });

  const updateMutation = useMutation({
    mutationFn: (input: {
      identifier: string;
      expectedRevision: number;
      stateName?: string;
      priority?: number;
      assigneeKey?: string | null;
    }) => trackerTrpcClient.issues.update.mutate(input),
    onSuccess: (updated) => {
      setConflictNotice(null);
      setActionStatus(
        `Updated ${updated.identifier} (${updated.state?.name ?? "updated"}).`,
      );
      void queryClient.invalidateQueries({ queryKey: ["tracker-triage"] });
    },
    onError: (error, variables) => {
      if (isConflictError(error)) {
        setConflictNotice(
          `${variables.identifier} was modified concurrently in Tracker. Reload the triage queue before retrying.`,
        );
        return;
      }
      setActionStatus(
        error instanceof Error
          ? error.message
          : `Failed to update ${variables.identifier}.`,
      );
    },
  });

  const states = bootstrap.data?.states ?? [];
  const actors = bootstrap.data?.actors ?? [];
  const issues = triageQueue.data ?? [];

  return (
    <Section title="Tracker triage">
      <div className="trk-toolbar">
        <Tabs<TeamFilter>
          label="Filter triage team"
          value={teamFilter}
          onChange={setTeamFilter}
          options={[
            { value: "all", label: "All", count: issues.length },
            { value: "SJ", label: "SJ" },
            { value: "AI", label: "AI" },
          ]}
        />
        <div className="trk-toolbar-actions">
          <Button
            variant="primary"
            onClick={() => {
              openQuickCreateIssue({
                teamKey: teamFilter === "SJ" ? "SJ" : "AI",
              });
            }}
          >
            <PlusIcon aria-hidden="true" />
            Create issue
          </Button>
          <ButtonLink href={trackerHomeHref()}>
            Open in Tracker
            <ExternalLinkIcon aria-hidden="true" />
          </ButtonLink>
        </div>
      </div>

      {conflictNotice === null ? null : (
        <div className="trk-banner-wrap">
          <Banner
            severity="warning"
            role="alert"
            actions={
              <Button
                onClick={() => {
                  setConflictNotice(null);
                  void triageQueue.refetch();
                }}
              >
                Reload queue
              </Button>
            }
          >
            {conflictNotice}
          </Banner>
        </div>
      )}

      {actionStatus === null ? null : (
        <div className="trk-banner-wrap">
          <Banner severity="info" role="status">
            {actionStatus}
          </Banner>
        </div>
      )}

      {triageQueue.isPending ? (
        <State kind="loading">Loading Tracker triage queue…</State>
      ) : triageQueue.isError ? (
        <DegradedTrackerFallback />
      ) : issues.length === 0 ? (
        <State kind="empty">Triage queue is clear.</State>
      ) : (
        <ul className="trk-list" aria-label="Tracker triage queue">
          {issues.map((issue) => (
            <li key={issue.identifier} className="trk-row">
              <div className="trk-row-main">
                <div className="trk-row-head">
                  <a className="trk-id-link" href={trackerIssueHref(issue)}>
                    {issue.identifier}
                  </a>
                  <span className="trk-title">{issue.title}</span>
                  {issue.labels.map((label) => (
                    <Chip key={label.name}>{label.name}</Chip>
                  ))}
                </div>
                <div className="trk-meta">
                  <span>{issue.state?.name ?? "Triage"}</span>
                  <span>·</span>
                  <span>r{String(issue.revision)}</span>
                  {issue.urgency === null ||
                  issue.urgency === undefined ? null : (
                    <>
                      <span>·</span>
                      <span>urgency:{issue.urgency}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="trk-controls">
                <select
                  className="trk-select"
                  aria-label={`Status for ${issue.identifier}`}
                  value={issue.state?.name ?? "Triage"}
                  disabled={updateMutation.isPending}
                  onChange={(event) => {
                    updateMutation.mutate({
                      identifier: issue.identifier,
                      expectedRevision: issue.revision,
                      stateName: event.target.value,
                    });
                  }}
                >
                  {(states.length > 0
                    ? states
                    : [
                        { id: "triage", name: "Triage" },
                        { id: "backlog", name: "Backlog" },
                        { id: "todo", name: "Todo" },
                        { id: "canceled", name: "Canceled" },
                      ]
                  ).map((st) => (
                    <option key={st.id} value={st.name}>
                      {st.name}
                    </option>
                  ))}
                </select>

                <select
                  className="trk-select"
                  aria-label={`Priority for ${issue.identifier}`}
                  value={String(issue.priority)}
                  disabled={updateMutation.isPending}
                  onChange={(event) => {
                    updateMutation.mutate({
                      identifier: issue.identifier,
                      expectedRevision: issue.revision,
                      priority: Number(event.target.value),
                    });
                  }}
                >
                  {PRIORITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <select
                  className="trk-select"
                  aria-label={`Assignee for ${issue.identifier}`}
                  value={issue.assignee?.key ?? ""}
                  disabled={updateMutation.isPending}
                  onChange={(event) => {
                    const nextKey = event.target.value;
                    updateMutation.mutate({
                      identifier: issue.identifier,
                      expectedRevision: issue.revision,
                      assigneeKey: nextKey === "" ? null : nextKey,
                    });
                  }}
                >
                  <option value="">Unassigned</option>
                  {dedupeAssigneeActors(actors, issue.assignee).map((actor) => (
                    <option key={actor.key} value={actor.key}>
                      {actor.name}
                    </option>
                  ))}
                </select>

                <Button
                  aria-label={`Accept ${issue.identifier}`}
                  disabled={updateMutation.isPending}
                  onClick={() => {
                    updateMutation.mutate({
                      identifier: issue.identifier,
                      expectedRevision: issue.revision,
                      stateName: "Backlog",
                    });
                  }}
                >
                  Accept
                </Button>
                <Button
                  aria-label={`Cancel ${issue.identifier}`}
                  disabled={updateMutation.isPending}
                  onClick={() => {
                    updateMutation.mutate({
                      identifier: issue.identifier,
                      expectedRevision: issue.revision,
                      stateName: "Canceled",
                    });
                  }}
                >
                  Cancel
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export const trackerClientModule: ClientModule = {
  id: "tracker",
  title: "Tracker",
  icon: ListTodoIcon,
  basePath: "/tracker",
  nav: [],
  commands: [
    {
      id: "create-issue",
      label: "Create Tracker issue",
      icon: PlusIcon,
      keywords: ["tracker", "issue", "triage", "bug", "new", "c"],
      run: () => {
        openQuickCreateIssue({});
      },
    },
  ],
  homeCards: [{ id: "triage", card: TrackerHomeCard }],
};
