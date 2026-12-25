import { randomUUID } from "node:crypto";
import type { BrowserEvent } from "#contract/fleet-schemas.ts";
import { sanitizeUrl } from "#security/policy.ts";
import { type ManagedSession, pushBounded } from "./types.ts";

const MAX_EVENTS = 200;

/** The host's most recent browser events, with secrets removed from URLs. */
export class EventLog {
  readonly recent: BrowserEvent[] = [];

  constructor(private readonly host: string) {}

  record(event: Omit<BrowserEvent, "id" | "timestamp" | "host">): void {
    pushBounded(
      this.recent,
      {
        id: `evt_${randomUUID().slice(0, 12)}`,
        timestamp: new Date().toISOString(),
        host: this.host,
        ...event,
        url: event.url === null ? null : sanitizeUrl(event.url),
      },
      MAX_EVENTS,
    );
  }

  recordTab(
    kind: BrowserEvent["kind"],
    session: ManagedSession,
    url: string | null,
    detail: string,
  ): void {
    this.record({
      kind,
      sessionId: session.id,
      profileName: session.profileName,
      agentId: session.agentId,
      url,
      detail,
    });
  }
}
