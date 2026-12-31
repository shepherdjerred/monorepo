import type { StreamRepairReport } from "@shepherdjerred/iris-protocol/interactive";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type {
  HydrateInput,
  SessionStreamStore,
} from "#src/sync/stream-store.ts";

const RETRY_DELAYS_MS = [500, 1000, 2000, 5000];

export type RepairDetail = Omit<StreamRepairReport, "sessionId">;

function textByPart(message: IrisMessage): ReadonlyMap<string, string> {
  return new Map(
    message.parts
      .filter((part) => part.type === "text")
      .map((part) => [part.partId, part.text]),
  );
}

/** Count messages whose text on screen differs from the server's text. */
export function countTextMismatches(
  local: readonly IrisMessage[],
  server: readonly IrisMessage[],
): number {
  const localById = new Map(local.map((message) => [message.id, message]));
  return server.filter((message) => {
    const shown = localById.get(message.id);
    if (shown === undefined) return true;
    const shownText = textByPart(shown);
    return [...textByPart(message)].some(
      ([partId, text]) => shownText.get(partId) !== text,
    );
  }).length;
}

/** Browser tabs open on this chat, or null where Web Locks is unavailable. */
export async function countSessionTabs(
  sessionId: string,
): Promise<number | null> {
  if (typeof navigator === "undefined" || !("locks" in navigator)) return null;
  const name = `iris-sse-lock-${sessionId}`;
  const { held = [], pending = [] } = await navigator.locks.query();
  return [...held, ...pending].filter((lock) => lock.name === name).length;
}

/**
 * Keeps one chat's live text equal to the server's. A gap in event numbers
 * triggers a refetch, and every finished reply is compared with the saved copy.
 */
export class StreamRepair {
  private readonly store: SessionStreamStore;
  private readonly fetchSnapshot: () => Promise<HydrateInput>;
  private readonly report: (detail: RepairDetail) => void;
  private readonly unsubscribe: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(options: {
    readonly store: SessionStreamStore;
    readonly fetchSnapshot: () => Promise<HydrateInput>;
    readonly report: (detail: RepairDetail) => void;
  }) {
    this.store = options.store;
    this.fetchSnapshot = options.fetchSnapshot;
    this.report = options.report;
    this.unsubscribe = this.store.onGap(() => void this.fillGap(0));
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.unsubscribe();
  }

  private async fillGap(attempt: number): Promise<void> {
    const localSeq = this.store.getSnapshot().stream.highestSeq;
    try {
      const server = await this.fetchSnapshot();
      if (this.stopped) return;
      this.store.resync(server);
      this.report({
        reason: "gap",
        localSeq,
        serverSeq: server.highestSeq,
        changedMessages: 0,
      });
    } catch {
      // The daemon is unreachable. Events stay held, so nothing is lost.
      if (this.stopped) return;
      const delay = RETRY_DELAYS_MS[attempt] ?? 5000;
      this.timer = setTimeout(() => void this.fillGap(attempt + 1), delay);
    }
  }

  /** Check in the background. A failed fetch is left to the next check. */
  readonly replyFinished = (): void => void this.verifyFinishedReply();

  async verifyFinishedReply(): Promise<void> {
    let server: HydrateInput;
    try {
      server = await this.fetchSnapshot();
    } catch {
      return; // The next finished reply or refetch checks again.
    }
    const { stream } = this.store.getSnapshot();
    if (
      this.stopped ||
      this.store.hasGap() ||
      stream.activeStreamId !== null ||
      server.highestSeq < stream.highestSeq
    ) {
      return;
    }
    const changedMessages =
      server.highestSeq === stream.highestSeq
        ? countTextMismatches(stream.messages, server.messages)
        : 0;
    this.store.hydrate(server);
    if (changedMessages > 0) {
      this.report({
        reason: "mismatch",
        localSeq: stream.highestSeq,
        serverSeq: server.highestSeq,
        changedMessages,
      });
    }
  }
}
