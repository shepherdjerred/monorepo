import path from "node:path";
import {
  BoardSlugSchema,
  ViewportSchema,
  type ArtifactKind,
  type Viewport,
} from "@shepherdjerred/artifacts/contract";
import type { ArtifactDetail } from "@shepherdjerred/artifacts/procedures";
import { z } from "zod";
import { humanizeSlug, localDate } from "#lib/artifacts/boards.ts";
import { usageError } from "#lib/artifacts/errors.ts";
import { parseKind, type ArtifactSource } from "#lib/artifacts/manifest.ts";
import { readTextFile } from "./files.ts";
import { parseCommandArgs, parseId } from "./options.ts";
import type { Runtime } from "./runtime.ts";

const OPTIONS = {
  board: { type: "string" },
  "board-title": { type: "string" },
  description: { type: "string" },
  title: { type: "string" },
  "note-file": { type: "string" },
  label: { type: "string", multiple: true },
  viewport: { type: "string" },
  "version-of": { type: "string" },
  kind: { type: "string" },
  "idempotency-key": { type: "string" },
  url: { type: "string" },
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

const DEFAULT_SIZE: Readonly<Record<ArtifactKind, { w: number; h: number }>> = {
  html: { w: 1440, h: 900 },
  site: { w: 1440, h: 900 },
  image: { w: 800, h: 600 },
  video: { w: 1280, h: 720 },
  pdf: { w: 794, h: 1123 },
  markdown: { w: 800, h: 1000 },
  cast: { w: 960, h: 540 },
  mermaid: { w: 960, h: 600 },
  workbook: { w: 1040, h: 680 },
  file: { w: 360, h: 220 },
};

const KeySchema = z.string().regex(/^[\w-]{16,112}$/u);

export type Plan = {
  paths: string[];
  kind: ArtifactKind | undefined;
  labels: string[];
  title: string | undefined;
  board: string | undefined;
  boardTitle: string | undefined;
  description: string | undefined;
  viewport: Viewport | undefined;
  versionOf: string | undefined;
  key: string | undefined;
  note: string | undefined;
  json: boolean;
};

export function parsePublishArgs(args: string[]) {
  return parseCommandArgs("publish", args, OPTIONS);
}

type ParsedValues = ReturnType<typeof parsePublishArgs>["values"];

function parseViewport(value: string): Viewport {
  const match = /^(\d{1,5})x(\d{1,5})$/u.exec(value);
  const parsed = ViewportSchema.safeParse({
    width: Number(match?.[1]),
    height: Number(match?.[2]),
  });
  if (match === null || !parsed.success)
    throw usageError(
      "--viewport must look like 1440x900 (width x height in px).",
    );
  return parsed.data;
}

function parseLabels(values: readonly string[] | undefined): string[] {
  return (values ?? [])
    .flatMap((value) => value.split(/[,|]/u))
    .map((label) => label.trim())
    .filter((label) => label !== "");
}

function validateIdempotencyKey(key: string | undefined): string | undefined {
  if (key !== undefined && !KeySchema.safeParse(key).success)
    throw usageError(
      "--idempotency-key must be 16-112 letters, digits, _ or -.",
    );
  return key;
}

function validateBoardSlug(board: string | undefined): string | undefined {
  if (board !== undefined && !BoardSlugSchema.safeParse(board).success)
    throw usageError(
      "--board must be a slug: lowercase letters, digits and -, starting with a letter or digit (63 characters at most).",
    );
  return board;
}

function parseBoardTitle(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed !== undefined && (trimmed === "" || trimmed.length > 200))
    throw usageError("--board-title must be 1-200 characters.");
  return trimmed;
}

function parseDescription(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed !== undefined && trimmed.length > 500)
    throw usageError("--description must be at most 500 characters.");
  return trimmed === "" ? undefined : trimmed;
}

function validateCombinations(plan: Plan): void {
  const { paths, labels, title, versionOf } = plan;
  if (paths.length === 0)
    throw usageError(
      "Usage: toolkit artifacts publish <path...>. Run `toolkit artifacts publish --help`.",
    );
  if (title !== undefined && paths.length > 1)
    throw usageError(
      "--title names one artifact; with several paths each is titled after its file (use --label A,B,C,D,E to tell concepts apart).",
    );
  if (versionOf !== undefined && paths.length > 1)
    throw usageError("--version-of publishes one artifact: pass one path.");
  if (labels.length > 0 && labels.length !== paths.length)
    throw usageError(
      `--label needs one label per path (${String(paths.length)} paths, ${String(labels.length)} labels).`,
    );
  if (versionOf !== undefined && labels.length > 0)
    throw usageError(
      "--label names new artifacts; it cannot go with --version-of.",
    );
}

export async function validatePlan(
  values: ParsedValues,
  paths: string[],
  runtime: Runtime,
): Promise<Plan> {
  const plan: Plan = {
    paths,
    kind: values.kind === undefined ? undefined : parseKind(values.kind),
    labels: parseLabels(values.label),
    title: values.title,
    board: validateBoardSlug(values.board),
    boardTitle: parseBoardTitle(values["board-title"]),
    description: parseDescription(values.description),
    viewport:
      values.viewport === undefined
        ? undefined
        : parseViewport(values.viewport),
    versionOf:
      values["version-of"] === undefined
        ? undefined
        : parseId(values["version-of"], "--version-of"),
    key: validateIdempotencyKey(values["idempotency-key"]),
    note:
      values["note-file"] === undefined
        ? undefined
        : await readTextFile(runtime, values["note-file"], "--note-file"),
    json: values.json,
  };
  validateCombinations(plan);
  return plan;
}

export function titlesFor(
  plan: Plan,
  sources: readonly ArtifactSource[],
  current: ArtifactDetail | null,
): string[] {
  return sources.map((source, index) => {
    const base = plan.title ?? current?.title ?? source.defaultTitle;
    const label = plan.labels[index];
    return label === undefined ? base : `${label} · ${base}`;
  });
}

export function resolveBoardTitle(options: {
  plan: Plan;
  several: boolean;
  firstTitle: string;
  workspace: string;
  now: Date;
}): string {
  const { plan, several, firstTitle, workspace, now } = options;
  if (plan.boardTitle !== undefined) return plan.boardTitle;
  if (!several && plan.title !== undefined) return plan.title;
  if (plan.board !== undefined) return humanizeSlug(plan.board);
  return several ? `${path.basename(workspace)} ${localDate(now)}` : firstTitle;
}

export function frameSize(
  kind: ArtifactKind,
  viewport: Viewport | undefined,
): { w: number; h: number } {
  return viewport === undefined
    ? DEFAULT_SIZE[kind]
    : { w: viewport.width, h: viewport.height };
}
