import { parseArgs } from "node:util";
import { ActionKindSchema } from "@shepherdjerred/browser/contract";
import { SecretFieldSchema } from "@shepherdjerred/browser/secret-fill-contract";
import { getBrowserClient } from "#lib/browser/spawn.ts";
import {
  printOut,
  requireTabId,
  splitRefOrSelector,
  WaitUntilSchema,
} from "./helpers.ts";

export async function handleOpenSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      session: { type: "string" },
      profile: { type: "string" },
      "wait-until": { type: "string", default: "domcontentloaded" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const tab = await client.tabs.open.mutate({
    sessionId: values.session,
    profileName: values.profile,
    url: positionals[0],
    waitUntil: WaitUntilSchema.parse(values["wait-until"]),
    timeoutMs: values.timeout === undefined ? 30_000 : Number(values.timeout),
  });
  printOut(tab, values.json, tab.id);
}

export async function handleNavSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tab: { type: "string" },
      "wait-until": { type: "string", default: "domcontentloaded" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const url = positionals[0];
  if (url === undefined) {
    throw new Error("Usage: toolkit browser nav <url> --tab <id>");
  }
  const client = await getBrowserClient();
  const tab = await client.tabs.navigate.mutate({
    tabId: requireTabId(values.tab),
    url,
    waitUntil: WaitUntilSchema.parse(values["wait-until"]),
    timeoutMs: values.timeout === undefined ? 30_000 : Number(values.timeout),
  });
  printOut(tab, values.json, `${tab.id} ${tab.url}`);
}

export async function handleTabSubcommand(args: string[]): Promise<void> {
  const action = args[0] ?? "list";
  const rest = args.slice(1);
  const client = await getBrowserClient();
  if (action === "list") {
    const { values } = parseArgs({
      args: rest,
      options: {
        session: { type: "string" },
        profile: { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
    const tabs = await client.tabs.list.query({
      sessionId: values.session,
      profileName: values.profile,
    });
    printOut(
      tabs,
      values.json,
      tabs.length === 0
        ? "No open tabs."
        : tabs
            .map(
              (t) =>
                `${t.id}  session=${t.sessionId}  profile=${t.profileName ?? "-"}  ${t.url}`,
            )
            .join("\n"),
    );
    return;
  }
  if (action === "close") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { json: { type: "boolean", default: false } },
    });
    const tabId = positionals[0];
    if (tabId === undefined) {
      throw new Error("Usage: toolkit browser tab close <tabId>");
    }
    const closed = await client.tabs.close.mutate({ tabId });
    printOut(
      { tabId, closed },
      values.json,
      closed ? `Closed ${tabId}` : `Tab ${tabId} not found`,
    );
    return;
  }
  throw new Error(`Unknown tab action "${action}"`);
}

export async function handleSnapSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      interactive: { type: "boolean", short: "i", default: false },
      diff: { type: "boolean", default: false },
      selector: { type: "string" },
      depth: { type: "string" },
      "max-chars": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const snap = await client.tabs.snapshot.mutate({
    tabId: requireTabId(values.tab),
    interactive: values.interactive,
    diff: values.diff,
    selector: values.selector,
    depth: values.depth === undefined ? undefined : Number(values.depth),
    maxChars:
      values["max-chars"] === undefined ? 32_000 : Number(values["max-chars"]),
  });
  printOut(snap, values.json, snap.text);
}

function resolveTargetArgs(
  values: {
    readonly ref?: string | undefined;
    readonly selector?: string | undefined;
  },
  positional: string | undefined,
  usage: string,
): {
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
} {
  if (values.ref !== undefined || values.selector !== undefined) {
    return { ref: values.ref, selector: values.selector };
  }
  if (positional === undefined) throw new Error(usage);
  return splitRefOrSelector(positional);
}

export async function handleActionVerb(
  verb: string,
  args: string[],
): Promise<void> {
  const kind = ActionKindSchema.parse(verb);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tab: { type: "string" },
      ref: { type: "string" },
      selector: { type: "string" },
      force: { type: "boolean", default: false },
      dx: { type: "string" },
      dy: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const tabId = requireTabId(values.tab);
  const client = await getBrowserClient();
  const timeoutMs =
    values.timeout === undefined ? 15_000 : Number(values.timeout);

  if (kind === "scroll") {
    const res = await client.tabs.action.mutate({
      tabId,
      kind,
      deltaX: values.dx === undefined ? 0 : Number(values.dx),
      deltaY: values.dy === undefined ? 600 : Number(values.dy),
      timeoutMs,
      force: values.force,
    });
    printOut(res, values.json, `scrolled ${res.url}`);
    return;
  }

  if (kind === "press") {
    const key = positionals[0];
    if (key === undefined) {
      throw new Error("Usage: toolkit browser press --tab <id> <key>");
    }
    const res = await client.tabs.action.mutate({
      tabId,
      kind,
      key,
      ref: values.ref,
      selector: values.selector,
      timeoutMs,
      force: values.force,
    });
    printOut(res, values.json, `pressed ${key}`);
    return;
  }

  const target = resolveTargetArgs(
    values,
    positionals[0],
    `Usage: toolkit browser ${verb} --tab <id> <ref-or-selector>`,
  );

  const textValue = positionals[1];
  const res = await client.tabs.action.mutate({
    tabId,
    kind,
    ...target,
    ...(kind === "fill" || kind === "type" ? { text: textValue ?? "" } : {}),
    ...(kind === "select" ? { value: textValue ?? "" } : {}),
    timeoutMs,
    force: values.force,
  });
  printOut(res, values.json, `${kind} ok (${res.url})`);
}

export async function handleFillSecretSubcommand(
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tab: { type: "string" },
      ref: { type: "string" },
      selector: { type: "string" },
      lease: { type: "string" },
      field: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const tabId = requireTabId(values.tab);
  const leaseId = values.lease?.trim();
  if (leaseId === undefined || leaseId.length === 0) {
    throw new Error(
      "Usage: toolkit browser fill-secret --tab <id> <ref|selector> --lease <leaseId> --field <slot>",
    );
  }
  const field = SecretFieldSchema.parse(values.field);
  const target = resolveTargetArgs(
    values,
    positionals[0],
    "fill-secret requires a target ref or selector",
  );
  const client = await getBrowserClient();
  const res = await client.tabs.fillSecret.mutate({
    tabId,
    ...target,
    leaseId,
    field,
    timeoutMs: values.timeout === undefined ? 10_000 : Number(values.timeout),
  });
  printOut(res, values.json, `fill-secret ${field} ok (${res.url})`);
}

export async function handleTabStateSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const tabId = requireTabId(values.tab);
  const client = await getBrowserClient();
  const res = await client.tabs.cleanStatus.query({ tabId });
  printOut(
    res,
    values.json,
    `${res.tabId} clean=${String(res.clean)} locked=${String(res.secretLocked)} ${res.url}`,
  );
}
