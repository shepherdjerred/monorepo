import { z } from "zod";

const UnknownRecordSchema = z.record(z.string(), z.unknown());

type SseParserState = {
  currentId: string | undefined;
  dataLines: string[];
};

function stripLeadingSpace(value: string): string {
  return value.startsWith(" ") ? value.slice(1) : value;
}

function parseSseData<T>(
  dataLines: readonly string[],
  lastEventId: string | undefined,
  parseEvent: (raw: unknown) => T,
): T | null {
  if (dataLines.length === 0) {
    return null;
  }
  const rawData = dataLines.join("\n").trim();
  if (rawData.length === 0) {
    return null;
  }
  const parsedJson: unknown = JSON.parse(rawData);
  const recordParsed = UnknownRecordSchema.safeParse(parsedJson);
  if (
    lastEventId !== undefined &&
    lastEventId.length > 0 &&
    recordParsed.success &&
    !("eventSeq" in recordParsed.data)
  ) {
    return parseEvent({ ...recordParsed.data, eventSeq: lastEventId });
  }
  return parseEvent(parsedJson);
}

async function processSseLine<T>(
  line: string,
  state: SseParserState,
  parseEvent: (raw: unknown) => T,
  onEvent: (event: T) => Promise<void> | void,
): Promise<void> {
  if (line === "") {
    const parsed = parseSseData(state.dataLines, state.currentId, parseEvent);
    state.dataLines = [];
    if (parsed !== null) {
      await onEvent(parsed);
    }
    return;
  }
  if (line.startsWith(":")) {
    return;
  }
  if (line.startsWith("id:")) {
    state.currentId = line.slice(3).trim();
    return;
  }
  if (line.startsWith("data:")) {
    state.dataLines.push(stripLeadingSpace(line.slice(5)));
  }
}

export async function readSseEventStream<T>(
  body: ReadableStream<Uint8Array>,
  parseEvent: (raw: unknown) => T,
  onEvent: (event: T) => Promise<void> | void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const state: SseParserState = { currentId: undefined, dataLines: [] };
  let buffer = "";

  try {
    let chunk = await reader.read();
    while (!chunk.done) {
      if (signal?.aborted === true) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        await processSseLine(line, state, parseEvent, onEvent);
      }
      chunk = await reader.read();
    }

    if (buffer.startsWith("data:")) {
      state.dataLines.push(stripLeadingSpace(buffer.slice(5)));
    }
    await processSseLine("", state, parseEvent, onEvent);
  } finally {
    reader.releaseLock();
  }
}
