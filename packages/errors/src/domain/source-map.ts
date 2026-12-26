import { z } from "zod";
import type {
  NormalizedSentryEvent,
  NormalizedStackFrame,
} from "#domain/envelope-normalize.ts";

function buildBase64Lookup(): Int8Array {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < 26; i += 1) {
    table[65 + i] = i;
    table[97 + i] = 26 + i;
  }
  for (let i = 0; i < 10; i += 1) {
    table[48 + i] = 52 + i;
  }
  table[43] = 62;
  table[47] = 63;
  return table;
}

const BASE64_LOOKUP = buildBase64Lookup();

const CONTEXT_RADIUS = 3;

const SourceMapV3Schema = z.object({
  version: z.literal(3),
  sources: z.array(z.string()),
  sourcesContent: z.array(z.string().nullable()).optional(),
  names: z.array(z.string()).optional(),
  mappings: z.string(),
  sourceRoot: z.string().optional(),
});

export class InvalidSourceMapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSourceMapError";
  }
}

export type StoredSourceMapRef = {
  readonly fileUrl: string;
  readonly mapJson: string;
};

type MappingSegment = {
  readonly genCol: number;
  readonly sourceIdx: number;
  readonly origLine: number;
  readonly origCol: number;
  readonly nameIdx: number | null;
};

export type ParsedSourceMap = {
  readonly sources: readonly string[];
  readonly sourcesContent: readonly (string | null)[];
  readonly names: readonly string[];
  readonly sourceRoot: string;
  readonly lines: readonly (readonly MappingSegment[])[];
};

export type SourceMapPosition = {
  readonly source: string;
  readonly line: number;
  readonly column: number;
  readonly name: string | null;
  readonly preContext: readonly string[];
  readonly contextLine: string | null;
  readonly postContext: readonly string[];
};

function decodeVlqValue(
  input: string,
  start: number,
): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let cursor = start;
  while (cursor < input.length) {
    const code = input.codePointAt(cursor) ?? -1;
    const digit = code >= 0 && code < 128 ? (BASE64_LOOKUP[code] ?? -1) : -1;
    if (digit === -1) {
      throw new InvalidSourceMapError(
        `Invalid Base64 VLQ character at offset ${String(cursor)}.`,
      );
    }
    cursor += 1;
    const continuation = (digit & 32) !== 0;
    result += (digit & 31) << shift;
    shift += 5;
    if (!continuation) {
      const negative = (result & 1) === 1;
      const magnitude = result >> 1;
      return { value: negative ? -magnitude : magnitude, next: cursor };
    }
  }
  throw new InvalidSourceMapError("Truncated Base64 VLQ segment in mappings.");
}

type DecodeState = {
  genCol: number;
  sourceIdx: number;
  origLine: number;
  origCol: number;
  nameIdx: number;
};

function decodeSegmentFields(rawSegment: string): number[] {
  const fields: number[] = [];
  let cursor = 0;
  while (cursor < rawSegment.length) {
    const decoded = decodeVlqValue(rawSegment, cursor);
    fields.push(decoded.value);
    cursor = decoded.next;
  }
  return fields;
}

function applyDecodedSegment(
  fields: readonly number[],
  state: DecodeState,
): MappingSegment | null {
  if (fields.length === 1) {
    state.genCol += fields[0] ?? 0;
    return null;
  }
  if (fields.length < 4) {
    throw new InvalidSourceMapError(
      "Source map segment must have 1, 4, or 5 VLQ fields.",
    );
  }
  state.genCol += fields[0] ?? 0;
  state.sourceIdx += fields[1] ?? 0;
  state.origLine += fields[2] ?? 0;
  state.origCol += fields[3] ?? 0;
  let segmentNameIdx: number | null = null;
  if (fields.length >= 5) {
    state.nameIdx += fields[4] ?? 0;
    segmentNameIdx = state.nameIdx;
  }
  return {
    genCol: state.genCol,
    sourceIdx: state.sourceIdx,
    origLine: state.origLine,
    origCol: state.origCol,
    nameIdx: segmentNameIdx,
  };
}

function decodeLineSegments(
  rawLine: string,
  state: DecodeState,
): MappingSegment[] {
  const segments: MappingSegment[] = [];
  state.genCol = 0;
  if (rawLine.length === 0) return segments;
  for (const rawSegment of rawLine.split(",")) {
    if (rawSegment.length === 0) continue;
    const segment = applyDecodedSegment(decodeSegmentFields(rawSegment), state);
    if (segment !== null) segments.push(segment);
  }
  segments.sort((a, b) => a.genCol - b.genCol);
  return segments;
}

function decodeMappings(mappings: string): MappingSegment[][] {
  const state: DecodeState = {
    genCol: 0,
    sourceIdx: 0,
    origLine: 0,
    origCol: 0,
    nameIdx: 0,
  };
  return mappings
    .split(";")
    .map((rawLine) => decodeLineSegments(rawLine, state));
}

export function parseSourceMapV3(rawJson: string): ParsedSourceMap {
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch {
    throw new InvalidSourceMapError("Source map must be valid JSON.");
  }
  const parsed = SourceMapV3Schema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidSourceMapError(
      `Invalid Source Map v3 payload: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return {
    sources: parsed.data.sources,
    sourcesContent: parsed.data.sourcesContent ?? [],
    names: parsed.data.names ?? [],
    sourceRoot: parsed.data.sourceRoot ?? "",
    lines: decodeMappings(parsed.data.mappings),
  };
}

function extractContextLines(
  content: string | null | undefined,
  lineOneBased: number,
): {
  readonly preContext: readonly string[];
  readonly contextLine: string | null;
  readonly postContext: readonly string[];
} {
  if (typeof content !== "string" || lineOneBased < 1) {
    return { preContext: [], contextLine: null, postContext: [] };
  }
  const allLines = content.split(/\r?\n/u);
  const idx = lineOneBased - 1;
  if (idx < 0 || idx >= allLines.length) {
    return { preContext: [], contextLine: null, postContext: [] };
  }
  return {
    preContext: allLines.slice(Math.max(0, idx - CONTEXT_RADIUS), idx),
    contextLine: allLines[idx] ?? null,
    postContext: allLines.slice(idx + 1, idx + 1 + CONTEXT_RADIUS),
  };
}

/**
 * Resolves a 1-based generated `(line, column)` position (as Sentry browser
 * stack frames report) to its original source position and surrounding lines.
 */
export function originalPositionFor(
  map: ParsedSourceMap,
  lineOneBased: number,
  columnOneBased: number,
): SourceMapPosition | null {
  if (lineOneBased < 1 || columnOneBased < 1) {
    return null;
  }
  const segments = map.lines[lineOneBased - 1];
  if (segments === undefined || segments.length === 0) {
    return null;
  }
  const targetCol = columnOneBased - 1;
  let match: MappingSegment | null = null;
  for (const segment of segments) {
    if (segment.genCol <= targetCol) {
      match = segment;
    } else {
      break;
    }
  }
  if (match === null) {
    return null;
  }
  const rawSource = map.sources[match.sourceIdx];
  if (rawSource === undefined) {
    return null;
  }
  const source =
    map.sourceRoot.length > 0 && !rawSource.startsWith(map.sourceRoot)
      ? `${map.sourceRoot.replace(/\/$/u, "")}/${rawSource.replace(/^\//u, "")}`
      : rawSource;
  const origLineOneBased = match.origLine + 1;
  const origColOneBased = match.origCol + 1;
  const name =
    match.nameIdx === null ? null : (map.names[match.nameIdx] ?? null);
  const context = extractContextLines(
    map.sourcesContent[match.sourceIdx],
    origLineOneBased,
  );
  return {
    source,
    line: origLineOneBased,
    column: origColOneBased,
    name,
    ...context,
  };
}

function normalizeAssetPath(raw: string): string {
  const trimmed = raw.trim();
  const withoutQuery = trimmed.split(/[?#]/u)[0] ?? trimmed;
  if (/^https?:\/\//iu.test(withoutQuery)) {
    try {
      return new URL(withoutQuery).pathname.replace(/^\/+/u, "");
    } catch {
      return withoutQuery;
    }
  }
  return withoutQuery
    .replace(/^app:\/\//iu, "")
    .replace(/^~\/+/u, "")
    .replace(/^\/+/u, "");
}

function findMatchingSourceMap(
  frame: NormalizedStackFrame,
  sourceMaps: readonly StoredSourceMapRef[],
): StoredSourceMapRef | null {
  const candidates: string[] = [];
  if (frame.absPath !== null && frame.absPath.length > 0) {
    candidates.push(frame.absPath);
  }
  if (frame.filename !== null && frame.filename.length > 0) {
    candidates.push(frame.filename);
  }
  if (candidates.length === 0) {
    return null;
  }
  for (const candidate of candidates) {
    const exact = sourceMaps.find((sm) => sm.fileUrl === candidate);
    if (exact !== undefined) return exact;
  }
  const normalizedCandidates = new Set(
    candidates.map((candidate) => normalizeAssetPath(candidate)),
  );
  for (const sm of sourceMaps) {
    if (normalizedCandidates.has(normalizeAssetPath(sm.fileUrl))) {
      return sm;
    }
  }
  return null;
}

export function symbolicateStackFrames(
  frames: readonly NormalizedStackFrame[],
  sourceMaps: readonly StoredSourceMapRef[],
): NormalizedStackFrame[] {
  if (sourceMaps.length === 0 || frames.length === 0) {
    return [...frames];
  }
  const cache = new Map<string, ParsedSourceMap | null>();
  const loadMap = (ref: StoredSourceMapRef): ParsedSourceMap | null => {
    const cached = cache.get(ref.fileUrl);
    if (cached !== undefined) return cached;
    try {
      const parsed = parseSourceMapV3(ref.mapJson);
      cache.set(ref.fileUrl, parsed);
      return parsed;
    } catch {
      cache.set(ref.fileUrl, null);
      return null;
    }
  };

  return frames.map((frame) => {
    if (frame.lineno === null || frame.colno === null) {
      return frame;
    }
    const matched = findMatchingSourceMap(frame, sourceMaps);
    if (matched === null) {
      return frame;
    }
    const parsed = loadMap(matched);
    if (parsed === null) {
      return frame;
    }
    const original = originalPositionFor(parsed, frame.lineno, frame.colno);
    if (original === null) {
      return frame;
    }
    return {
      ...frame,
      filename: original.source,
      absPath: original.source,
      lineno: original.line,
      colno: original.column,
      function: original.name ?? frame.function,
      preContext:
        original.preContext.length > 0 ? original.preContext : frame.preContext,
      contextLine: original.contextLine ?? frame.contextLine,
      postContext:
        original.postContext.length > 0
          ? original.postContext
          : frame.postContext,
    };
  });
}

export function symbolicateEvent(
  event: NormalizedSentryEvent,
  sourceMaps: readonly StoredSourceMapRef[],
): NormalizedSentryEvent {
  if (sourceMaps.length === 0 || event.exceptions.length === 0) {
    return event;
  }
  return {
    ...event,
    exceptions: event.exceptions.map((exc) => ({
      ...exc,
      frames: symbolicateStackFrames(exc.frames, sourceMaps),
    })),
  };
}
