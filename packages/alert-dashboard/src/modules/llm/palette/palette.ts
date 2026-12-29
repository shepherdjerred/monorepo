/** Finds LLM Console records for the command palette. */
import { z } from "zod";

import type {
  ModuleSearch,
  ModuleSearchResult,
} from "#client/platform/module.ts";
import { fetchLlmJson } from "#modules/llm/api.ts";
import { providerTitle } from "#modules/llm/presentation.ts";
import {
  CatalogReportSchema,
  FleetHostSchema,
  SessionRowSchema,
} from "#modules/llm/reports/schema.ts";
import {
  ModelAliasSchema,
  TraceArchiveRowSchema,
  TraceIdParamSchema,
  VirtualKeyRecordSchema,
} from "#modules/llm/schema.ts";
import {
  aliasSelection,
  hostSelection,
  keySelection,
  modelSelection,
  rangeSince,
  sessionSelection,
  traceSelection,
} from "#modules/llm/workbench/search.ts";

/** Enough of each kind to pick from, without one kind hiding the others. */
const PER_KIND = 5;
const RECENT = 200;

type Finder = (
  needle: string,
  signal: AbortSignal,
) => Promise<ModuleSearchResult[]>;

function has(needle: string, ...texts: readonly (string | null)[]): boolean {
  return texts.some((text) => text?.toLowerCase().includes(needle) === true);
}

function to(path: string, selected: string): string {
  return `${path}?selected=${encodeURIComponent(selected)}`;
}

const findKeys: Finder = async (needle, signal) => {
  const keys = await fetchLlmJson(
    "/keys",
    z.array(VirtualKeyRecordSchema),
    signal,
  );
  return keys
    .filter((key) => has(needle, key.name, key.workload, key.key_prefix))
    .map((key) => ({
      id: `key-${key.id}`,
      group: "LLM keys",
      label: key.name,
      detail: `${key.workload} · ${key.key_prefix}`,
      to: to("/llm/policies", keySelection(key.id)),
    }));
};

const findAliases: Finder = async (needle, signal) => {
  const aliases = await fetchLlmJson(
    "/aliases",
    z.array(ModelAliasSchema),
    signal,
  );
  return aliases
    .filter((alias) => has(needle, alias.alias, alias.target_model))
    .map((alias) => ({
      id: `alias-${alias.alias}`,
      group: "LLM aliases",
      label: alias.alias,
      detail: `${alias.target_provider}/${alias.target_model}`,
      to: to("/llm/policies", aliasSelection(alias.alias)),
    }));
};

const findModels: Finder = async (needle, signal) => {
  const { models } = await fetchLlmJson(
    "/catalog",
    CatalogReportSchema,
    signal,
  );
  return models
    .filter((model) => has(needle, model.id, model.displayName))
    .map((model) => ({
      id: `model-${model.id}`,
      group: "LLM models",
      label: model.id,
      detail: providerTitle(model.provider),
      to: to("/llm/models", modelSelection(model.id)),
    }));
};

const findHosts: Finder = async (needle, signal) => {
  const hosts = await fetchLlmJson(
    "/fleet/parity",
    z.array(FleetHostSchema),
    signal,
  );
  return hosts
    .filter(({ host }) => has(needle, host))
    .map(({ host }) => ({
      id: `host-${host}`,
      group: "LLM hosts",
      label: host,
      detail: "Harnesses, proxy and certificate",
      to: to("/llm/fleet", hostSelection(host)),
    }));
};

const findSessions: Finder = async (needle, signal) => {
  const since = rangeSince("7d").toString();
  const sessions = await fetchLlmJson(
    `/sessions?since=${encodeURIComponent(since)}&limit=${String(RECENT)}`,
    z.array(SessionRowSchema),
    signal,
  );
  return sessions
    .filter((session) =>
      has(needle, session.session_key, session.agent_key, session.caller),
    )
    .map((session) => ({
      id: `session-${session.session_key}`,
      group: "LLM sessions",
      label: session.session_key,
      detail: `${session.caller ?? "Unknown"} on ${session.host ?? "an unknown host"}`,
      to: to("/llm/traces", sessionSelection(session.session_key)),
    }));
};

const findTraces: Finder = async (needle, signal) => {
  const traces = await fetchLlmJson(
    `/traces?limit=${String(RECENT)}`,
    z.array(TraceArchiveRowSchema),
    signal,
  );
  return traces
    .filter((trace) => has(needle, trace.trace_id, trace.caller, trace.model))
    .map((trace) => ({
      id: `trace-${trace.trace_id}-${trace.span_id}`,
      group: "LLM traces",
      label: `${trace.caller} · ${trace.provider}/${trace.model}`,
      detail: `${trace.billing_mode.toUpperCase()} · ${trace.host}`,
      to: to("/llm/traces", traceSelection(trace.trace_id, trace.span_id)),
    }));
};

const FINDERS: readonly Finder[] = [
  findKeys,
  findAliases,
  findModels,
  findHosts,
  findSessions,
  findTraces,
];

export const llmPaletteSearch: ModuleSearch = async (query, signal) => {
  const text = query.trim();
  if (text === "") return [];
  // An older gateway lacks some reports, which must not hide the rest.
  const found = await Promise.allSettled(
    FINDERS.map((find) => find(text.toLowerCase(), signal)),
  );
  signal.throwIfAborted();
  const failed = found.filter((result) => result.status === "rejected");
  if (failed.length === found.length) throw failed[0]?.reason;
  const results = found.flatMap((result) =>
    result.status === "fulfilled" ? result.value.slice(0, PER_KIND) : [],
  );
  return TraceIdParamSchema.safeParse(text).success
    ? [
        {
          id: `trace-jump-${text}`,
          group: "LLM Console",
          label: `Inspect LLM trace ${text.slice(0, 12)}…`,
          detail: "Open in Traces",
          to: `/llm/traces?traceId=${encodeURIComponent(text)}`,
        },
        ...results,
      ]
    : results;
};
