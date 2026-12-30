import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { findEntityRefs } from "@shepherdjerred/ops-model/entity-refs.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  AmendExperimentSchema,
  CreateExperimentSchema,
  DiscardExperimentSchema,
  EditExperimentSchema,
  EvidenceExperimentSchema,
  ExperimentListQuerySchema,
  ExperimentRefSchema,
  ExperimentRetention,
  HandoffExperimentSchema,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
  type Experiment,
} from "./contract.ts";
import { ExperimentFailure, pacificDate } from "./domain.ts";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";

/** The machine scope that lets a first-party caller (toolkit) use the API. */
export const EXPERIMENTS_SCOPE = "experiments";

export type ExperimentsTRPCContext = ConsoleTRPCContext & {
  readonly store: ExperimentStore;
  readonly now: () => Date;
  readonly mentions: {
    readonly trackerUrl?: string | undefined;
    readonly incidentsApiUrl?: string | undefined;
    readonly mentionsTimeoutMs?: number | undefined;
    readonly mentionsFetch?:
      | ((input: string, init?: RequestInit) => Promise<Response>)
      | undefined;
  };
};

const FAILURE_CODES = {
  400: "BAD_REQUEST",
  404: "NOT_FOUND",
  409: "CONFLICT",
  422: "UNPROCESSABLE_CONTENT",
} as const;

const { router, t } = createConsoleTRPC<ExperimentsTRPCContext>();

/**
 * Every procedure is an operator's or toolkit's. The identity schemes already
 * refused any request they could not name, so this narrows the caller to the
 * actor an audit event records and maps the domain's refusals to tRPC codes
 * (the statuses the REST routes answer with).
 */
const operatorProcedure = t.procedure.use(async ({ ctx, next }) => {
  const { identity } = ctx;
  let actor: string;
  if (identity.kind === "viewer") {
    actor = identity.login;
  } else if (
    identity.kind === "machine" &&
    identity.scopes.includes(EXPERIMENTS_SCOPE)
  ) {
    actor = identity.id;
  } else {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Authenticated operator required",
    });
  }
  const result = await next({ ctx: { actor } });
  if (!result.ok && result.error.cause instanceof ExperimentFailure) {
    const failure = result.error.cause;
    throw new TRPCError({
      code: FAILURE_CODES[failure.status],
      message: failure.message,
      cause: failure,
    });
  }
  return result;
});

const IdInput = z.strictObject({ id: ExperimentRefSchema });

function idOf({ id }: z.output<typeof IdInput>): string {
  return id;
}

async function loadExperimentOrThrow(
  ctx: ExperimentsTRPCContext,
  input: z.output<typeof IdInput>,
): Promise<Experiment> {
  // `idOf` keeps oxlint from reading the store's `find` as `Array#find`.
  const experiment = await ctx.store.find(idOf(input), pacificDate(ctx.now()));
  if (experiment === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Experiment not found",
    });
  }
  return experiment;
}

function commandInput<Input extends z.ZodType>(input: Input) {
  return z.strictObject({ id: ExperimentRefSchema, input });
}

function commit(
  ctx: ExperimentsTRPCContext & { readonly actor: string },
  write: ExperimentWrite,
) {
  const at = ctx.now();
  return ctx.store.write(write, {
    actor: ctx.actor,
    at: at.toISOString(),
    today: pacificDate(at),
  });
}

const str = z.string().min(1);
const MentionItemSchema = z.object({
  identifier: str,
  kind: z.enum(["tracker-issue", "forum-thread", "incident"]),
  title: z.string(),
  status: z.string(),
  url: z.url(),
  reasons: z.array(z.enum(["relation", "link", "mention"])).min(1),
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
const MentionSourceSchema = z.object({
  source: str,
  status: z.enum(["ok", "unavailable"]),
  error: z.string().optional(),
  items: z.array(MentionItemSchema),
});
const items = z.array(MentionItemSchema);
const sources = z.array(MentionSourceSchema);
const ExperimentMentions = {
  input: z.strictObject({
    id: ExperimentRefSchema,
    limit: z.int().min(1).max(200).default(50),
  }),
  upstream: z.object({ ref: str, kind: str, items, sources }),
  result: z.strictObject({
    ref: str,
    queriedRefs: z.array(str),
    items,
    sources,
  }),
};
export const experimentsRouter = router({
  experiments: router({
    list: operatorProcedure
      .input(ExperimentListQuerySchema)
      .query(async ({ ctx, input }) => ({
        items: await ctx.store.list(input, pacificDate(ctx.now())),
      })),
    find: operatorProcedure
      .input(IdInput)
      .query(({ ctx, input }) => loadExperimentOrThrow(ctx, input)),
    create: operatorProcedure
      .input(CreateExperimentSchema)
      .mutation(({ ctx, input }) => commit(ctx, { kind: "create", input })),
    edit: operatorProcedure
      .input(commandInput(EditExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "edit", input } }),
      ),
    start: operatorProcedure
      .input(commandInput(StartExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "start", input } }),
      ),
    discard: operatorProcedure
      .input(commandInput(DiscardExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "discard", input } }),
      ),
    amend: operatorProcedure
      .input(commandInput(AmendExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "amend", input } }),
      ),
    link: operatorProcedure
      .input(commandInput(LinkExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "link", input } }),
      ),
    evidence: operatorProcedure
      .input(commandInput(EvidenceExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "evidence", input } }),
      ),
    handoff: operatorProcedure
      .input(commandInput(HandoffExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "handoff", input } }),
      ),
    review: operatorProcedure
      .input(commandInput(ReviewExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "review", input } }),
      ),
    retention: operatorProcedure
      .input(ExperimentRetention.input)
      .mutation(({ ctx, input }) => ctx.store.prune(input, ctx.now())),
    mentions: operatorProcedure
      .input(ExperimentMentions.input)
      .query(async ({ ctx, input }) =>
        resolveExperimentMentions(
          ctx.mentions,
          await loadExperimentOrThrow(ctx, input),
          input.limit,
        ),
      ),
  }),
});

export type ExperimentsRouter = typeof experimentsRouter;

type MentionItem = z.output<typeof MentionItemSchema>;
type MentionSource = z.output<typeof MentionSourceSchema>;
function eventTexts(ev: Experiment["timeline"][number]) {
  const out: (string | undefined)[] = [];
  if ("link" in ev && ev.link?.kind === "tracker") out.push(ev.link.issue);
  if ("link" in ev && ev.link?.kind === "url")
    out.push(ev.link.url, ev.link.label);
  if ("note" in ev) out.push(ev.note);
  if ("reason" in ev) out.push(ev.reason);
  if ("rationale" in ev) out.push(ev.rationale);
  if ("plan" in ev) out.push(...Object.values(ev.plan));
  return out;
}
function extractMentionRefs(exp: Experiment): string[] {
  const refs = new Set<string>();
  const texts = [
    exp.identifier,
    exp.title,
    ...Object.values(exp.plan),
    ...Object.values(exp.originalPlan ?? {}),
    ...exp.timeline.flatMap(eventTexts),
  ];
  for (const s of texts) {
    if (s !== undefined && s !== "")
      for (const hit of findEntityRefs(s, { urls: true })) refs.add(hit.ref.id);
  }
  return [...refs].slice(0, 8);
}
function dedupeMentions(list: readonly MentionItem[]): MentionItem[] {
  const map = new Map<string, MentionItem>();
  for (const next of list) {
    const key = `${next.kind}:${next.identifier}`;
    const p = map.get(key);
    map.set(
      key,
      p === undefined
        ? next
        : {
            ...p,
            reasons: [...new Set([...p.reasons, ...next.reasons])],
            snippet: p.snippet ?? next.snippet,
            updatedAt:
              p.updatedAt >= next.updatedAt ? p.updatedAt : next.updatedAt,
          },
    );
  }
  return [...map.values()].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
}
async function fetchMentions(
  name: string,
  url: string,
  ms: number,
  fn: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<{ items: MentionItem[]; sources: MentionSource[] }> {
  const ac = new AbortController();
  const timer = setTimeout(() => {
    ac.abort(new Error(`Timed out after ${String(ms)}ms`));
  }, ms);
  try {
    const headers = { accept: "application/json" };
    const res = await fn(url, { headers, signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)} from ${name}`);
    const p = ExperimentMentions.upstream.parse(await res.json());
    const srcList: MentionSource[] =
      p.sources.length === 0
        ? [{ source: name, status: "ok", items: p.items }]
        : p.sources;
    return { items: p.items, sources: srcList };
  } catch (error_: unknown) {
    const c: unknown = ac.signal.aborted ? ac.signal.reason : error_;
    const error =
      c instanceof Error && c.message !== "" ? c.message : "Source unavailable";
    return {
      items: [],
      sources: [{ source: name, status: "unavailable", error, items: [] }],
    };
  } finally {
    clearTimeout(timer);
  }
}
const upstreamPair = (n: string, b: string | undefined, p: string) =>
  b === undefined || b === ""
    ? []
    : [[n, `${b.replace(/\/$/u, "")}${p}`] as const];
async function resolveExperimentMentions(
  opts: ExperimentsTRPCContext["mentions"],
  exp: Experiment,
  limit: number,
): Promise<z.output<typeof ExperimentMentions.result>> {
  const ref = exp.identifier ?? exp.id;
  const queriedRefs = extractMentionRefs(exp);
  const upstreams = [
    ...upstreamPair("tracker", opts.trackerUrl, "/api/mentions"),
    ...upstreamPair("incidents", opts.incidentsApiUrl, "/mentions"),
  ];
  if (queriedRefs.length === 0 || upstreams.length === 0)
    return { ref, queriedRefs, items: [], sources: [] };
  const ms = opts.mentionsTimeoutMs ?? 2500;
  const fn = opts.mentionsFetch ?? ((u, init) => fetch(u, init));
  const settled = await Promise.all(
    upstreams.flatMap(([name, base]) =>
      queriedRefs.map((q) => {
        const qs = `ref=${encodeURIComponent(q)}&limit=${String(limit)}&localOnly=1`;
        return fetchMentions(name, `${base}?${qs}`, ms, fn);
      }),
    ),
  );
  const merged = dedupeMentions(settled.flatMap((r) => r.items)).slice(
    0,
    limit,
  );
  const byName = new Map<string, MentionSource>();
  for (const s of settled.flatMap((r) => r.sources)) {
    const prev = byName.get(s.source);
    const unavailable =
      prev?.status === "unavailable" || s.status === "unavailable";
    const error = prev?.error ?? s.error;
    byName.set(s.source, {
      source: s.source,
      status: unavailable ? "unavailable" : "ok",
      ...(error === undefined ? {} : { error }),
      items: dedupeMentions([...(prev?.items ?? []), ...s.items]),
    });
  }
  return { ref, queriedRefs, items: merged, sources: [...byName.values()] };
}
