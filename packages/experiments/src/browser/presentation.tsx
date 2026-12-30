import { EntityChip, RichText } from "@shepherdjerred/console-client";
import {
  Banner,
  Button,
  Chip,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded/index.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import "./experiments.css";
import { useExperimentsApi } from "./api.ts";

import type {
  ExperimentLink,
  ExperimentPlan,
  ExperimentSummary,
} from "@shepherdjerred/experiments/contract";

export const EXPERIMENTS_PATH = "/experiments";
export const NEW_EXPERIMENT_PATH = "/experiments/new";

export const PLAN_FIELDS = [
  { name: "change", label: "Proposed change" },
  { name: "hypothesis", label: "Hypothesis" },
  { name: "scope", label: "Affected scope" },
  { name: "successCriteria", label: "Success criteria" },
  { name: "measurementMethod", label: "Measurement method" },
  { name: "baseline", label: "Baseline notes (optional)" },
  { name: "guardrails", label: "Guardrails (optional)" },
] as const satisfies readonly { name: keyof ExperimentPlan; label: string }[];

export const DECISIONS = {
  keep: "Keep",
  revert: "Revert",
  inconclusive: "Inconclusive",
  extend: "Extend",
} as const;

export function experimentRef(
  item: Pick<ExperimentSummary, "id" | "identifier">,
): string {
  return item.identifier ?? item.id;
}

export function experimentPath(id: string): string {
  return `${EXPERIMENTS_PATH}/${encodeURIComponent(id)}`;
}

export function experimentStatusLabel(item: ExperimentSummary): string {
  if (item.isDue) return "Review due";
  if (item.decision !== null) return DECISIONS[item.decision];
  if (item.status === "discarded") return "Discarded";
  return item.status === "draft" ? "Draft" : "Running";
}

export function ExperimentStatus({
  item,
}: {
  readonly item: ExperimentSummary;
}) {
  const label = experimentStatusLabel(item);
  if (item.isDue) return <Chip severity="warning">{label}</Chip>;
  return <Chip>{label}</Chip>;
}

export function EvidenceSummary({
  item,
}: {
  readonly item: Pick<
    ExperimentSummary,
    "status" | "isDue" | "evidenceCount" | "lastEvidenceAt"
  >;
}) {
  if (item.evidenceCount === 0) {
    if (item.isDue) return <Chip severity="warning">0 · missing</Chip>;
    return <span className="ui-muted">0</span>;
  }
  return (
    <span>
      {String(item.evidenceCount)}
      {item.lastEvidenceAt !== null && (
        <>
          {" · "}
          <span className="ui-muted">
            <ExperimentTime date={item.lastEvidenceAt} />
          </span>
        </>
      )}
    </span>
  );
}

const calendarDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const pacificDateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Los_Angeles",
});

export function ReviewDate({ date }: { readonly date: string | null }) {
  if (date === null) return "—";
  return (
    <time dateTime={date}>
      {calendarDate.format(new Date(`${date}T00:00:00Z`))}
    </time>
  );
}

export function ExperimentTime({ date }: { readonly date: string }) {
  return (
    <time dateTime={date}>{pacificDateTime.format(new Date(date))} PT</time>
  );
}

export function LinkedReference({ link }: { readonly link: ExperimentLink }) {
  switch (link.kind) {
    case "tracker":
      return (
        <a
          href={`${APP_HOSTS.tracker}/issues/${encodeURIComponent(link.issue)}`}
        >
          {link.issue}
        </a>
      );
    case "flag":
      return (
        <a
          href={`${APP_HOSTS.flags}/${link.deployment
            .split("/")
            .map((part) => encodeURIComponent(part))
            .join("/")}/${encodeURIComponent(link.key)}`}
        >
          {link.deployment} / {link.key}
        </a>
      );
    case "url":
      return <a href={link.url}>{link.label}</a>;
  }
}

export function FormError({ error }: { readonly error: Error | null }) {
  const focusTarget = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error !== null) focusTarget.current?.focus();
  }, [error]);
  if (error === null) return null;
  return (
    <div ref={focusTarget} tabIndex={-1}>
      <Banner severity="error" role="alert">
        {error.message}
      </Banner>
    </div>
  );
}

export function ExperimentLoadError({
  errors,
  retry,
  fetching,
}: {
  readonly errors: LoadedErrors;
  readonly retry: () => void;
  readonly fetching: boolean;
}) {
  return (
    <State
      kind="error"
      action={
        <Button type="button" onClick={retry} disabled={fetching}>
          Try again
        </Button>
      }
    >
      {Loaded.messageOf(errors[0].error)}
    </State>
  );
}

export function ExperimentRefreshWarning({
  errors,
  fetching,
  retry,
}: {
  readonly errors: readonly { readonly error: unknown }[];
  readonly fetching: boolean;
  readonly retry: () => void;
}) {
  const first = errors[0];
  if (first === undefined) return null;
  return (
    <Banner
      severity="warning"
      role="status"
      actions={
        <Button type="button" onClick={retry} disabled={fetching}>
          Try again
        </Button>
      }
    >
      Could not refresh Experiments. {Loaded.messageOf(first.error)}
    </Banner>
  );
}

export function ExperimentMentionsSection(p: { api: string; id: string }) {
  const { client, trpc } = useExperimentsApi(p.api);
  const { data, error, isPending } = useQuery({
    queryKey: [
      "experiments",
      p.api,
      ...trpc.experiments.mentions.queryKey({ id: p.id }),
    ],
    queryFn: ({ signal }) =>
      client.experiments.mentions.query({ id: p.id }, { signal }),
    retry: false,
  });
  const err = error === null ? null : Loaded.messageOf(error);
  const missing = (data?.sources ?? [])
    .filter((s) => s.status === "unavailable")
    .map((s) => (s.error === undefined ? s.source : `${s.source} (${s.error})`))
    .join(", ");
  const items = data?.items ?? [];
  const count = items.length > 0 ? { count: items.length } : {};
  const warnings: [string, string][] = [];
  if (err !== null)
    warnings.push(["Unavailable", `Backlink lookup failed: ${err}`]);
  if (missing !== "") {
    const text = `Some mention sources are unavailable: ${missing}`;
    warnings.push(["Partial results", text]);
  }
  return (
    <Section title="Mentioned in" {...count}>
      <div className="ui-section-body">
        {warnings.map(([label, text]) => (
          <Banner key={label} severity="warning" label={label}>
            {text}
          </Banner>
        ))}
        {data === undefined && isPending ? (
          <State kind="loading">Checking mentions…</State>
        ) : items.length > 0 ? (
          <ul className="experiments-mentions-list" aria-label="Mentioned in">
            {items.map((m) => (
              <li key={`${m.kind}:${m.identifier}`}>
                <div>
                  <EntityChip refId={m.identifier} showKind title={m.title} />
                  <a href={m.url} target="_blank" rel="noreferrer">
                    {m.title}
                  </a>
                  <Chip>{m.status}</Chip>
                  {m.reasons.map((r) => (
                    <Chip key={r}>{r}</Chip>
                  ))}
                </div>
                {m.snippet !== null && (
                  <RichText as="p" className="ui-muted" text={m.snippet} />
                )}
              </li>
            ))}
          </ul>
        ) : err !== null || missing !== "" ? null : (
          <State kind="empty">Not mentioned elsewhere yet.</State>
        )}
      </div>
    </Section>
  );
}
