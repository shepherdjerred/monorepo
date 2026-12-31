import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  AmendExperimentSchema,
  CreateExperimentSchema,
  DiscardExperimentSchema,
  EditExperimentSchema,
  EvidenceExperimentSchema,
  ExperimentListQuerySchema,
  ExperimentRefSchema,
  HandoffExperimentSchema,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
  type Experiment,
} from "@shepherdjerred/experiments/contract";
import { parseArgs } from "node:util";
import { z } from "zod";
import { callExperiments, type ExperimentsClient } from "#lib/experiments.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { sessionActor } from "#lib/tracker/context.ts";
import {
  assertStartablePlan,
  assertSubcommandFlags,
  buildInlinePayload,
  LINK_OPTIONS,
  type InlineFlagValues,
} from "./payload.ts";

const HELP = `toolkit experiments - Plan, run, and review experiments in Hub

  list [--view all|due|running|drafts|decided|discarded] [--q <query>]
  show <id>
  create --file <path|-> [--owner <name>] [--start]
  edit <id> --expected-revision <n> --file <path|->
  start <id> --expected-revision <n>
  discard <id> --expected-revision <n> [--reason <text> | --file <path|->]
  amend <id> --expected-revision <n> --file <path|->
  link <id> --expected-revision <n> (--file <path|-> | --link <entity-ref> [--label <text>] | --tracker <ISSUE> | --flag <deployment:key> | --link-url <url> --label <text>)
  evidence <id> --expected-revision <n> (--file <path|-> | --note <text> [--link <entity-ref> [--label <text>] | --tracker <ISSUE> | --flag <deployment:key> | --link-url <url> --label <text>])
  handoff <id> --expected-revision <n> (--file <path|-> | --to <actor> [--note <text>])
  review <id> --expected-revision <n> (--file <path|-> | --outcome <keep|revert|inconclusive|extend> --rationale <text> [--review-date <YYYY-MM-DD>] [--waive-evidence <reason>])

--file reads a JSON object. Use - to read stdin. On create, owner defaults to
the current session actor when omitted; --start validates and starts the
experiment immediately. All writes accept --request-id <uuid> for safe retries.
Read the latest revision with show before a new edit.
All commands accept --json and --url <origin>. Set EXPERIMENTS_MACHINE_TOKEN
explicitly for a custom origin. The default origin uses the credential broker.`;

const COMMON = {
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const MUTATION_OPTIONS = {
  ...COMMON,
  "expected-revision": { type: "string" },
  "request-id": { type: "string" },
  file: { type: "string" },
  owner: { type: "string" },
  start: { type: "boolean", default: false },
  ...LINK_OPTIONS,
  note: { type: "string" },
  outcome: { type: "string" },
  rationale: { type: "string" },
  reason: { type: "string" },
  "review-date": { type: "string" },
  to: { type: "string" },
  "waive-evidence": { type: "string" },
} as const;

const INLINE_SUBCOMMANDS = new Set([
  "discard",
  "link",
  "evidence",
  "handoff",
  "review",
]);

const MUTATION_SUBCOMMANDS = new Set([
  "create",
  "edit",
  "start",
  "discard",
  "amend",
  "link",
  "evidence",
  "handoff",
  "review",
]);

/**
 * The write a subcommand sends, its input checked against the API's schema
 * first so a malformed file fails before any request.
 */
function mutation(
  subcommand: string,
  id: string,
  raw: unknown,
): ((client: ExperimentsClient) => Promise<Experiment>) | undefined {
  switch (subcommand) {
    case "edit": {
      const input = EditExperimentSchema.parse(raw);
      return (client) => client.experiments.edit.mutate({ id, input });
    }
    case "start": {
      const input = StartExperimentSchema.parse(raw);
      return (client) => client.experiments.start.mutate({ id, input });
    }
    case "discard": {
      const input = DiscardExperimentSchema.parse(raw);
      return (client) => client.experiments.discard.mutate({ id, input });
    }
    case "amend": {
      const input = AmendExperimentSchema.parse(raw);
      return (client) => client.experiments.amend.mutate({ id, input });
    }
    case "link": {
      const input = LinkExperimentSchema.parse(raw);
      return (client) => client.experiments.link.mutate({ id, input });
    }
    case "evidence": {
      const input = EvidenceExperimentSchema.parse(raw);
      return (client) => client.experiments.evidence.mutate({ id, input });
    }
    case "handoff": {
      const input = HandoffExperimentSchema.parse(raw);
      return (client) => client.experiments.handoff.mutate({ id, input });
    }
    case "review": {
      const input = ReviewExperimentSchema.parse(raw);
      return (client) => client.experiments.review.mutate({ id, input });
    }
    default:
      return undefined;
  }
}

function withHubUrl<T extends { id: string }>(
  experiment: T,
): T & { url: string } {
  const url = new URL(
    `/experiments/${encodeURIComponent(experiment.id)}`,
    APP_HOSTS.hub,
  ).href;
  return { ...experiment, url };
}

function printResult(result: unknown, json: boolean): void {
  console.log(JSON.stringify(result, null, json ? undefined : 2));
}

function experimentId(positionals: readonly string[]): string {
  if (positionals.length !== 1)
    throw new Error("Supply exactly one experiment ID.");
  return ExperimentRefSchema.parse(positionals[0]);
}

function expectedRevision(raw: string | undefined): number {
  const value =
    raw === undefined || !/^\d+$/u.test(raw) ? Number.NaN : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(
      "Supply --expected-revision with a positive integer from `toolkit experiments show`.",
    );
  }
  return value;
}

async function readPayload(
  file: string | undefined,
): Promise<Record<string, unknown>> {
  if (file === undefined || file === "") {
    throw new Error("Supply --file <path|-> with a JSON object.");
  }
  const text =
    file === "-" ? await Bun.stdin.text() : await Bun.file(file).text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("The input must be valid JSON.");
  }
  const input = z.record(z.string(), z.unknown()).safeParse(payload);
  if (!input.success) throw new Error("The input must be a JSON object.");
  if (
    Object.hasOwn(input.data, "requestId") ||
    Object.hasOwn(input.data, "expectedRevision")
  ) {
    throw new Error(
      "Use --request-id and --expected-revision to supply write metadata.",
    );
  }
  return input.data;
}

async function listExperiments(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { ...COMMON, view: { type: "string" }, q: { type: "string" } },
  });
  const filter = ExperimentListQuerySchema.parse({
    view: values.view,
    q: values.q,
  });
  const result = await callExperiments(values.url, {}, (client) =>
    client.experiments.list.query(filter),
  );
  printResult(
    { ...result, items: result.items.map((item) => withHubUrl(item)) },
    values.json,
  );
}

async function showExperiment(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: COMMON,
    allowPositionals: true,
  });
  const id = experimentId(positionals);
  const record = await callExperiments(values.url, {}, (client) =>
    client.experiments.find.query({ id }),
  );
  printResult(withHubUrl(record), values.json);
}

async function resolveDefaultOwner(): Promise<string> {
  let actor: Awaited<ReturnType<typeof sessionActor>>;
  try {
    const config = await loadToolkitConfig();
    actor = await sessionActor({}, config);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not determine default experiment owner from session identity (${detail}). Supply "owner" in the JSON input or pass --owner <name>.`,
      { cause: error },
    );
  }
  const label = actor.kind === "human" ? actor.name : actor.key;
  return label.trim().slice(0, 200);
}

async function resolveMutationInput(
  subcommand: string,
  values: InlineFlagValues,
): Promise<Record<string, unknown>> {
  if (subcommand === "start") return {};
  if (values.file === undefined && INLINE_SUBCOMMANDS.has(subcommand)) {
    return buildInlinePayload(subcommand, values);
  }
  return readPayload(values.file);
}

async function createAndMaybeStart(options: {
  readonly urlOverride: string | undefined;
  readonly body: z.output<typeof CreateExperimentSchema>;
  readonly requestId: string;
  readonly startImmediately: boolean;
  readonly json: boolean;
}): Promise<void> {
  if (options.startImmediately) assertStartablePlan(options.body);
  const created = await callExperiments(
    options.urlOverride,
    { requestId: options.requestId },
    (client) => client.experiments.create.mutate(options.body),
  );
  if (!options.startImmediately) {
    printResult(withHubUrl(created), options.json);
    return;
  }
  const startRequestId = crypto.randomUUID();
  const input = StartExperimentSchema.parse({
    requestId: startRequestId,
    expectedRevision: created.revision,
  });
  try {
    const started = await callExperiments(
      options.urlOverride,
      { requestId: startRequestId },
      (client) => client.experiments.start.mutate({ id: created.id, input }),
    );
    printResult(withHubUrl(started), options.json);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    const hubUrl = withHubUrl(created).url;
    throw new Error(
      `Created experiment ${created.id} (${hubUrl}) at revision ${String(created.revision)}, but starting it failed: ${detail} Resume with: toolkit experiments start ${created.id} --expected-revision ${String(created.revision)}`,
      { cause: error },
    );
  }
}

async function mutateExperiment(
  subcommand: string,
  args: string[],
): Promise<void> {
  if (!MUTATION_SUBCOMMANDS.has(subcommand))
    throw new Error(`Unknown experiments subcommand: ${subcommand}`);
  const { values, positionals } = parseArgs({
    args,
    options: MUTATION_OPTIONS,
    allowPositionals: true,
  });
  assertSubcommandFlags(subcommand, values);
  const requestId = z.uuid().parse(values["request-id"] ?? crypto.randomUUID());

  if (subcommand === "create") {
    if (positionals.length > 0 || values["expected-revision"] !== undefined) {
      throw new Error(
        "Create takes --file and generates a new experiment ID and revision.",
      );
    }
    const input = await readPayload(values.file);
    const owner =
      values.owner ?? input["owner"] ?? (await resolveDefaultOwner());
    await createAndMaybeStart({
      urlOverride: values.url,
      body: CreateExperimentSchema.parse({ ...input, owner, requestId }),
      requestId,
      startImmediately: values.start,
      json: values.json,
    });
    return;
  }

  if (subcommand === "start" && values.file !== undefined) {
    throw new Error("Start takes the experiment ID and --expected-revision.");
  }
  const id = experimentId(positionals);
  const input = await resolveMutationInput(subcommand, values);
  const write = mutation(subcommand, id, {
    ...input,
    requestId,
    expectedRevision: expectedRevision(values["expected-revision"]),
  });
  if (write === undefined)
    throw new Error(`Unknown experiments subcommand: ${subcommand}`);
  const record = await callExperiments(values.url, { requestId }, write);
  printResult(withHubUrl(record), values.json);
}

export async function handleExperimentsCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    ["--help", "-h"].includes(subcommand) ||
    args.some((argument) => argument === "--help" || argument === "-h")
  ) {
    console.log(HELP);
    return;
  }
  if (subcommand === "list") await listExperiments(args);
  else if (subcommand === "show") await showExperiment(args);
  else
    await mutateExperiment(
      subcommand === "cancel" ? "discard" : subcommand,
      args,
    );
}
