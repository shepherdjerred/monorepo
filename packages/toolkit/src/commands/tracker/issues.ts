import { z } from "zod";
import {
  BulkUpdateIssuesSchema,
  CreateIssueSchema,
  EffortSchema,
  ImpactSchema,
  IssueKindSchema,
  IssueListSchema,
  StateTypeSchema,
  UpdateIssueSchema,
  UrgencySchema,
  type ActorEnvelope,
} from "@shepherdjerred/tracker/contract";
import type { TrackerClient } from "#lib/tracker/client.ts";
import { attachFiles } from "#lib/tracker/attachments.ts";
import {
  clearable,
  integer,
  localToday,
  required,
  textInput,
  type TrackerOptions,
} from "./options.ts";

export type TrackerCommandContext = {
  client: TrackerClient;
  url: string;
  actor: () => Promise<ActorEnvelope>;
};

function singleOption(
  values: string[] | undefined,
  flag: string,
): string | undefined {
  if ((values?.length ?? 0) > 1) throw new Error(`${flag} takes one value`);
  return values?.[0];
}

function priorityPatch(value: string | undefined) {
  if (value === undefined) return {};
  return value.toLowerCase() === "auto"
    ? { priorityManual: false }
    : { priority: integer(value) };
}

function triageFields(options: TrackerOptions) {
  return {
    ...priorityPatch(options.priority),
    kind: IssueKindSchema.nullable()
      .optional()
      .parse(clearable(singleOption(options.kind, "--kind")?.toLowerCase())),
    urgency: UrgencySchema.nullable()
      .optional()
      .parse(
        clearable(singleOption(options.urgency, "--urgency")?.toLowerCase()),
      ),
    impact: ImpactSchema.nullable()
      .optional()
      .parse(
        clearable(singleOption(options.impact, "--impact")?.toLowerCase()),
      ),
    effort: EffortSchema.nullable()
      .optional()
      .parse(
        clearable(singleOption(options.effort, "--effort")?.toLowerCase()),
      ),
  };
}

function listInput(options: TrackerOptions, search?: string) {
  return IssueListSchema.parse({
    teamKey: options.team,
    projectSlug: options.project,
    states: options.state,
    labels: options.label,
    kinds: options.kind?.map((value) => value.toLowerCase()),
    urgencies: options.urgency?.map((value) => value.toLowerCase()),
    impacts: options.impact?.map((value) => value.toLowerCase()),
    efforts: options.effort?.map((value) => value.toLowerCase()),
    assigneeKey: options.assignee,
    creatorKey: options.creator,
    priority: integer(options.priority),
    includeArchived: options["include-archived"],
    parentIdentifier: options.parent?.toUpperCase(),
    dueBefore: options["due-before"],
    dueAfter: options["due-after"],
    // The server never guesses a time zone: overdue is relative to this day.
    ...(options.overdue
      ? { overdue: true, today: options.today ?? localToday() }
      : {}),
    limit: options.limit === "all" ? "all" : integer(options.limit),
    cursor: options.cursor,
    sort: options.sort,
    dir: options["sort-dir"]?.toLowerCase(),
    search,
  });
}

async function issueDescriptionInput(
  options: TrackerOptions,
): Promise<string | undefined> {
  const hasDescription =
    options.description !== undefined ||
    options["description-file"] !== undefined;
  const hasBody =
    options.body !== undefined || options["body-file"] !== undefined;
  if (hasDescription && hasBody) {
    throw new Error(
      "Use --description/--description-file or --body/--body-file, not both",
    );
  }
  return hasBody
    ? textInput(options.body, options["body-file"])
    : textInput(options.description, options["description-file"]);
}

async function create(context: TrackerCommandContext, options: TrackerOptions) {
  if ((options.state?.length ?? 0) > 1)
    throw new Error("Create takes one --state");
  const triage = triageFields(options);
  const description = await issueDescriptionInput(options);
  const teamKey = required(options.team, "--team");
  const title = required(options.title, "--title");
  return context.client.issues.create.mutate(
    CreateIssueSchema.parse({
      actor: await context.actor(),
      teamKey,
      title,
      description,
      ...triage,
      projectSlug: options.project,
      assigneeKey: options.assignee,
      parentIdentifier: clearable(options.parent?.toUpperCase(), "NONE"),
      dueDate: clearable(options.due),
      labels: options.label,
      ...stateReference(options.state?.[0]),
    }),
  );
}

async function update(
  context: TrackerCommandContext,
  identifier: string,
  options: TrackerOptions,
) {
  const fields = patchFields(options);
  const description = await issueDescriptionInput(options);
  const expectedRevision = integer(options["expected-revision"]);
  const state = options.state?.[0];
  const states =
    state === undefined
      ? []
      : await context.client.states.list.query({
          teamKey: identifier.split("-")[0],
        });
  const selected =
    state === undefined
      ? undefined
      : states.find((item) => item.name === state || item.type === state);
  if (state !== undefined && selected === undefined)
    throw new Error(`Unknown state: ${state}`);
  return context.client.issues.update.mutate(
    UpdateIssueSchema.parse({
      actor: await context.actor(),
      identifier,
      title: options.title,
      description,
      ...fields,
      stateName: selected?.name,
      expectedRevision,
    }),
  );
}

/** A state flag is a state type when it names one, otherwise a state name. */
function stateReference(state: string | undefined) {
  if (state === undefined) return {};
  const stateType = StateTypeSchema.safeParse(state);
  return stateType.success
    ? { stateType: stateType.data }
    : { stateName: state };
}

/** The flags `issue update` and `issue bulk-update` share. */
function patchFields(options: TrackerOptions) {
  if (options.archive && options.unarchive)
    throw new Error("Choose --archive or --unarchive");
  if ((options.state?.length ?? 0) > 1)
    throw new Error("Update takes one --state");
  return {
    ...triageFields(options),
    projectSlug: clearable(options.project),
    assigneeKey: clearable(options.assignee),
    parentIdentifier: clearable(options.parent?.toUpperCase(), "NONE"),
    dueDate: clearable(options.due),
    addLabels: options["add-label"],
    removeLabels: options["remove-label"],
    ...(options.archive || options.unarchive
      ? { archived: options.archive }
      : {}),
  };
}

/** One patch for many issues, applied all-or-nothing by the server. */
async function bulkUpdate(
  context: TrackerCommandContext,
  identifiers: string[],
  options: TrackerOptions,
) {
  for (const flag of [
    "title",
    "description",
    "description-file",
    "body",
    "body-file",
    "expected-revision",
  ] as const)
    if (options[flag] !== undefined)
      throw new Error(`bulk-update does not take --${flag}`);
  const patch = {
    ...patchFields(options),
    ...stateReference(options.state?.[0]),
  };
  return context.client.issues.bulkUpdate.mutate(
    BulkUpdateIssuesSchema.parse({
      actor: await context.actor(),
      identifiers: identifiers.map((value) => value.toUpperCase()),
      // Teams resolve the state themselves, so it is passed through as given.
      patch,
    }),
  );
}

async function comments(
  context: TrackerCommandContext,
  args: string[],
  options: TrackerOptions,
) {
  const action = required(
    args[0],
    "comment action (add, list, update, delete)",
  );
  const reference = required(args[1], "Issue identifier or comment ID");
  if (action === "list")
    return context.client.comments.list.query({
      identifier: reference.toUpperCase(),
    });
  const actor = await context.actor();
  if (action === "delete")
    return context.client.comments.delete.mutate({ actor, id: reference });
  const body = required(
    await textInput(options.body, options["body-file"]),
    "--body or --body-file",
  );
  if (action === "add")
    return context.client.comments.create.mutate({
      actor,
      identifier: reference.toUpperCase(),
      body,
    });
  if (action === "update")
    return context.client.comments.update.mutate({
      actor,
      id: reference,
      body,
    });
  throw new Error(`Unknown comment action: ${action}`);
}

export async function issueCommand(
  context: TrackerCommandContext,
  args: string[],
  options: TrackerOptions,
): Promise<unknown> {
  const action = required(args[0], "Issue action");
  if (action === "list")
    return withIssueUrls(
      context,
      await context.client.issues.list.query(listInput(options)),
    );
  if (action === "search") {
    const input = listInput(options, required(args[1], "Search text"));
    if (!options["all-states"] && input.states.length === 0)
      input.states = ["triage", "backlog", "unstarted", "started"];
    return withIssueUrls(
      context,
      await context.client.issues.list.query(input),
    );
  }
  if (action === "create") return create(context, options);
  if (action === "comment") return comments(context, args.slice(1), options);
  if (action === "bulk-update")
    return bulkUpdate(context, args.slice(1), options);
  const identifier = required(args[1], "Issue identifier").toUpperCase();
  if (action === "view")
    return {
      ...(await context.client.issues.byIdentifier.query({ identifier })),
      url: context.url + "/issues/" + identifier,
    };
  if (action === "events")
    return context.client.issues.activity.query({ identifier, limit: 500 });
  if (action === "update") return update(context, identifier, options);
  return action === "attach"
    ? attachFiles(context, identifier, args.slice(2), await context.actor())
    : issueMutation(context, args, options);
}

function withIssueUrls(
  context: TrackerCommandContext,
  result: Awaited<ReturnType<TrackerClient["issues"]["list"]["query"]>>,
) {
  return {
    ...result,
    items: result.items.map((issue) => ({
      ...issue,
      url: context.url + "/issues/" + issue.identifier,
    })),
  };
}

async function issueMutation(
  context: TrackerCommandContext,
  args: string[],
  options: TrackerOptions,
): Promise<unknown> {
  const { client } = context;
  const action = required(args[0], "Issue action");
  const identifier = required(args[1], "Issue identifier").toUpperCase();
  const actor = await context.actor();
  if (action === "vote")
    return options.remove
      ? client.votes.remove.mutate({ actor, identifier })
      : client.votes.cast.mutate({
          actor,
          identifier,
          ...(options.note === undefined ? {} : { note: options.note }),
        });
  if (action === "relate")
    return client.relations.create.mutate({
      actor,
      identifier,
      target: required(args[2], "Target issue").toUpperCase(),
      type: z
        .enum(["blocks", "blocked-by", "duplicate", "related"])
        .parse(options.type),
    });
  if (action === "delete")
    return client.issues.delete.mutate({
      actor,
      identifier,
      expectedRevision: z
        .number()
        .int()
        .positive()
        .parse(integer(options["expected-revision"])),
    });
  throw new Error(`Unknown issue action: ${action}`);
}
