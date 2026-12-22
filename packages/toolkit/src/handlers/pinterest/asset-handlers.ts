import { parseArgs } from "node:util";
import type { PinterestJsonObject } from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import { parseJsonObjectInput } from "#commands/pinterest/client.ts";
import {
  pinterestBoardsListCommand,
  pinterestPinGetCommand,
} from "#commands/pinterest/read.ts";
import {
  pinterestAudiencesListCommand,
  pinterestKeywordsListCommand,
} from "#commands/pinterest/read-analytics.ts";
import {
  pinterestAudienceMutateCommand,
  pinterestBoardMutateCommand,
  pinterestKeywordsMutateCommand,
  pinterestPinCreateCommand,
  pinterestPinDeleteCommand,
  pinterestPinUpdateCommand,
} from "#commands/pinterest/write-assets.ts";
import { PINTEREST_COMMON_OPTS } from "./ads-handlers.ts";

export async function handlePin(args: string[]): Promise<void> {
  const first = args[0];
  const action =
    first === "get" ||
    first === "create" ||
    first === "update" ||
    first === "delete"
      ? first
      : "get";
  const rest = action === first ? args.slice(1) : args;
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...PINTEREST_COMMON_OPTS,
      board: { type: "string" },
      image: { type: "string" },
      "image-url": { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      "alt-text": { type: "string" },
      link: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const base = {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
  };

  if (action === "create") {
    if (values.board === undefined) {
      throw new Error(
        "Usage: toolkit pinterest pin create --board <id> (--image <path> | --image-url <url>) [--title ...] [--description ...] [--alt-text ...] [--link ...]",
      );
    }
    await pinterestPinCreateCommand({
      ...base,
      boardId: values.board,
      imagePath: values.image,
      imageUrl: values["image-url"],
      title: values.title,
      description: values.description,
      altText: values["alt-text"],
      link: values.link,
    });
    return;
  }
  const pinId = positionals[0];
  if (pinId === undefined) {
    throw new Error(`Usage: toolkit pinterest pin ${action} <pinId>`);
  }
  if (action === "get") {
    await pinterestPinGetCommand({ ...base, pinId });
    return;
  }
  if (action === "delete") {
    await pinterestPinDeleteCommand({ ...base, pinId });
    return;
  }
  const patch = await parseJsonObjectInput(values.file, values["input-json"]);
  await pinterestPinUpdateCommand({ ...base, pinId, patch });
}

function buildBoardCreatePayload(values: {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly privacy?: string | undefined;
}): PinterestJsonObject {
  if (values.name === undefined) {
    throw new Error(
      "Usage: toolkit pinterest boards create --name <name> [--description ...] [--privacy PUBLIC|SECRET]",
    );
  }
  return {
    name: values.name,
    ...(values.description === undefined
      ? {}
      : { description: values.description }),
    ...(values.privacy === undefined
      ? {}
      : { privacy: values.privacy.toUpperCase() }),
  };
}

export async function handleBoards(args: string[]): Promise<void> {
  const first = args[0];
  const action =
    first === "list" ||
    first === "pins" ||
    first === "create" ||
    first === "update"
      ? first
      : "list";
  const rest = action === first ? args.slice(1) : args;
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...PINTEREST_COMMON_OPTS,
      name: { type: "string" },
      description: { type: "string" },
      privacy: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const base = {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
  };
  if (action === "list") {
    await pinterestBoardsListCommand(base);
    return;
  }
  if (action === "pins") {
    const boardId = positionals[0];
    if (boardId === undefined) {
      throw new Error("Usage: toolkit pinterest boards pins <boardId>");
    }
    await pinterestBoardsListCommand({ ...base, boardId });
    return;
  }
  if (action === "create") {
    const hasJson =
      values.file !== undefined || values["input-json"] !== undefined;
    const payload = hasJson
      ? await parseJsonObjectInput(values.file, values["input-json"])
      : buildBoardCreatePayload(values);
    await pinterestBoardMutateCommand({ ...base, action: "create", payload });
    return;
  }
  const boardId = positionals[0];
  if (boardId === undefined) {
    throw new Error(
      "Usage: toolkit pinterest boards update <boardId> --file <json>",
    );
  }
  const payload = await parseJsonObjectInput(values.file, values["input-json"]);
  await pinterestBoardMutateCommand({
    ...base,
    action: "update",
    boardId,
    payload,
  });
}

export async function handleAudiences(args: string[]): Promise<void> {
  const first = args[0];
  const action =
    first === "list" || first === "create" || first === "update"
      ? first
      : "list";
  const rest = action === first ? args.slice(1) : args;
  const { values, positionals } = parseArgs({
    args: rest,
    options: PINTEREST_COMMON_OPTS,
    allowPositionals: true,
    strict: true,
  });
  const base = {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
  };
  if (action === "list") {
    await pinterestAudiencesListCommand(base);
    return;
  }
  const payload = await parseJsonObjectInput(values.file, values["input-json"]);
  await pinterestAudienceMutateCommand({
    ...base,
    action,
    audienceId: positionals[0],
    payload,
  });
}

export async function handleKeywords(args: string[]): Promise<void> {
  const first = args[0];
  const action =
    first === "list" || first === "create" || first === "update"
      ? first
      : "list";
  const rest = action === first ? args.slice(1) : args;
  const { values } = parseArgs({
    args: rest,
    options: { ...PINTEREST_COMMON_OPTS, parent: { type: "string" } },
    allowPositionals: false,
    strict: true,
  });
  const base = {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
  };
  if (action === "list") {
    if (values.parent === undefined) {
      throw new Error(
        "Usage: toolkit pinterest keywords --parent <campaignId|adGroupId>",
      );
    }
    await pinterestKeywordsListCommand({ ...base, parentId: values.parent });
    return;
  }
  const payload = await parseJsonObjectInput(values.file, values["input-json"]);
  await pinterestKeywordsMutateCommand({ ...base, action, payload });
}
