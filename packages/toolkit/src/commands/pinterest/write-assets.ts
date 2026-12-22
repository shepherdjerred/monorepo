import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { formatJson } from "#lib/output/formatter.ts";
import type {
  PinterestCreatePinInput,
  PinterestJsonObject,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import { getPinterestClient, resolveAccountId } from "./client.ts";
import { formatPinMarkdown } from "./format.ts";
import {
  checkBudgetGuard,
  outputMutation,
  type PinterestWriteOptions,
} from "./write.ts";

function inferImageContentType(filePath: string): "image/png" | "image/jpeg" {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  throw new Error(
    `Unsupported image extension "${ext}". Expected .png, .jpg, or .jpeg.`,
  );
}

export async function pinterestPinCreateCommand(
  options: PinterestWriteOptions & {
    readonly boardId: string;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly altText?: string | undefined;
    readonly link?: string | undefined;
    readonly imagePath?: string | undefined;
    readonly imageUrl?: string | undefined;
  },
): Promise<void> {
  if (
    (options.imagePath === undefined && options.imageUrl === undefined) ||
    (options.imagePath !== undefined && options.imageUrl !== undefined)
  ) {
    throw new Error("Provide exactly one of --image <path> or --image-url.");
  }

  let mediaSource: PinterestCreatePinInput["media_source"];
  if (options.imagePath === undefined) {
    mediaSource = {
      source_type: "image_url",
      url: options.imageUrl ?? "",
    };
  } else {
    const bytes = await readFile(options.imagePath);
    mediaSource = {
      source_type: "image_base64",
      content_type: inferImageContentType(options.imagePath),
      data: bytes.toString("base64"),
    };
  }

  const payload: PinterestCreatePinInput = {
    board_id: options.boardId,
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    ...(options.altText === undefined ? {} : { alt_text: options.altText }),
    ...(options.link === undefined ? {} : { link: options.link }),
    media_source: mediaSource,
  };

  const previewPayload =
    mediaSource.source_type === "image_base64"
      ? {
          ...payload,
          media_source: {
            source_type: "image_base64",
            content_type: mediaSource.content_type,
            data: `<base64 ${String(mediaSource.data.length)} chars>`,
          },
        }
      : payload;

  if (options.dryRun === true) {
    outputMutation({
      title: "Pinterest Pin create",
      json: options.json === true,
      dryRun: true,
      payload: previewPayload,
    });
    return;
  }

  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const pin = await client.createPin(payload);
  console.log(options.json === true ? formatJson(pin) : formatPinMarkdown(pin));
}

export async function pinterestPinUpdateCommand(
  options: PinterestWriteOptions & {
    readonly pinId: string;
    readonly patch: PinterestJsonObject;
  },
): Promise<void> {
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Pin update (${options.pinId})`,
      json: options.json === true,
      dryRun: true,
      payload: options.patch,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const pin = await client.updatePin(options.pinId, options.patch);
  console.log(options.json === true ? formatJson(pin) : formatPinMarkdown(pin));
}

export async function pinterestPinDeleteCommand(
  options: PinterestWriteOptions & { readonly pinId: string },
): Promise<void> {
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Pin delete (${options.pinId})`,
      json: options.json === true,
      dryRun: true,
      payload: { pinId: options.pinId },
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  await client.deletePin(options.pinId);
  console.log(
    options.json === true
      ? formatJson({ deleted: true, pinId: options.pinId })
      : `Deleted Pin ${options.pinId}.`,
  );
}

export async function pinterestBoardMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly boardId?: string | undefined;
    readonly payload: PinterestJsonObject;
  },
): Promise<void> {
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Board ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payload,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createBoard(options.payload)
      : await client.updateBoard(options.boardId ?? "", options.payload);
  outputMutation({
    title: `Pinterest Board ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payload,
    result,
  });
}

export async function pinterestKeywordsMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly payload: PinterestJsonObject;
  },
): Promise<void> {
  const accountId = resolveAccountId(options.accountId);
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Keywords ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payload,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createKeywords(accountId, options.payload)
      : await client.updateKeywords(accountId, options.payload);
  outputMutation({
    title: `Pinterest Keywords ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payload,
    result,
  });
}

export async function pinterestAudienceMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly audienceId?: string | undefined;
    readonly payload: PinterestJsonObject;
  },
): Promise<void> {
  const accountId = resolveAccountId(options.accountId);
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Audience ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payload,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createAudience(accountId, options.payload)
      : await client.updateAudience(
          accountId,
          options.audienceId ?? "",
          options.payload,
        );
  outputMutation({
    title: `Pinterest Audience ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payload,
    result,
  });
}

const BUDGETED_API_PATH_RE =
  /^\/ad_accounts\/([^/?#]+)\/(campaigns|ad_groups)\/?(?:\?.*)?$/u;
const RawJsonObjectSchema = z.record(z.string(), z.unknown());

function extractRawBudgetPayloads(body: unknown): PinterestJsonObject[] {
  const list = Array.isArray(body) ? body : body === undefined ? [] : [body];
  const payloads: PinterestJsonObject[] = [];
  for (const entry of list) {
    const parsed = RawJsonObjectSchema.safeParse(entry);
    if (parsed.success) {
      payloads.push(parsed.data);
    }
  }
  return payloads;
}

export async function pinterestApiCommand(
  options: PinterestWriteOptions & {
    readonly method: "GET" | "POST" | "PATCH" | "DELETE";
    readonly apiPath: string;
    readonly body?: unknown;
  },
): Promise<void> {
  const budgetedMatch =
    options.method === "POST" || options.method === "PATCH"
      ? BUDGETED_API_PATH_RE.exec(options.apiPath)
      : null;

  const budgetSimulation =
    budgetedMatch === null
      ? undefined
      : await checkBudgetGuard({
          kind: budgetedMatch[2] === "campaigns" ? "campaign" : "ad_group",
          accountId: decodeURIComponent(
            budgetedMatch[1] ?? resolveAccountId(options.accountId),
          ),
          payloads: extractRawBudgetPayloads(options.body),
          options,
        });

  if (options.dryRun === true && options.method !== "GET") {
    outputMutation({
      title: `Pinterest API ${options.method} ${options.apiPath}`,
      json: options.json === true,
      dryRun: true,
      payload: options.body ?? {},
      budgetSimulation,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: options.method !== "GET",
  });
  const result = await client.requestRaw(options.method, options.apiPath, {
    body: options.body,
  });
  console.log(formatJson(result));
}
