/**
 * Live SSE stream subscription for `/api/security/events/stream`.
 * Shares one EventSource per URL and invalidates security queries on each frame
 * or reconnect.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import {
  SECURITY_API_PREFIX,
  SECURITY_STREAM_EVENT,
  SecurityStreamFrameSchema,
  type SecurityStreamFrame,
} from "#shared/contract.ts";
import { securityKeys } from "#client/api.ts";

export type SecurityStreamSnapshot = {
  readonly connected: boolean;
  readonly lastFrame: SecurityStreamFrame | null;
};

type Listener = {
  readonly onChange: () => void;
  readonly onInvalidation: () => void;
};

const INITIAL_SNAPSHOT: SecurityStreamSnapshot = {
  connected: false,
  lastFrame: null,
};

export function securityStreamUrl(projectSlug: string | null): string {
  const base = `${SECURITY_API_PREFIX}/events/stream`;
  return projectSlug === null
    ? base
    : `${base}?project=${encodeURIComponent(projectSlug)}`;
}

class SecurityEventChannel {
  private readonly listeners = new Set<Listener>();
  private source: EventSource | null = null;
  private state: SecurityStreamSnapshot = INITIAL_SNAPSHOT;
  private hadDisconnect = false;

  constructor(private readonly url: string) {}

  readonly getSnapshot = (): SecurityStreamSnapshot => this.state;

  attach(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.source === null && typeof EventSource !== "undefined") {
      this.source = this.connect();
    }
    return () => {
      this.detach(listener);
    };
  }

  private detach(listener: Listener): void {
    this.listeners.delete(listener);
    if (this.listeners.size > 0 || this.source === null) return;
    this.source.close();
    this.source = null;
    this.hadDisconnect = false;
    this.state = INITIAL_SNAPSHOT;
  }

  private emit(next: SecurityStreamSnapshot): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener.onChange();
    }
  }

  private invalidateAll(): void {
    for (const listener of this.listeners) {
      listener.onInvalidation();
    }
  }

  private connect(): EventSource {
    const eventSource = new EventSource(this.url);
    eventSource.addEventListener("open", () => {
      if (this.hadDisconnect) {
        this.invalidateAll();
      }
      this.emit({ ...this.state, connected: true });
    });
    eventSource.addEventListener("error", () => {
      this.hadDisconnect = true;
      this.emit({ ...this.state, connected: false });
    });
    eventSource.addEventListener(SECURITY_STREAM_EVENT, (event) => {
      const payload = z.string().parse(event.data);
      const frame = SecurityStreamFrameSchema.parse(JSON.parse(payload));
      this.invalidateAll();
      this.emit({ connected: true, lastFrame: frame });
    });
    return eventSource;
  }
}

const channelRegistry = new Map<string, SecurityEventChannel>();

function getChannel(url: string): SecurityEventChannel {
  let channel = channelRegistry.get(url);
  if (channel === undefined) {
    channel = new SecurityEventChannel(url);
    channelRegistry.set(url, channel);
  }
  return channel;
}

const getServerSnapshot = (): SecurityStreamSnapshot => INITIAL_SNAPSHOT;

export function useSecurityStream(
  projectSlug: string | null,
  enabled = true,
): SecurityStreamSnapshot {
  const queryClient = useQueryClient();
  const channel = getChannel(securityStreamUrl(projectSlug));
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!enabled) {
        return () => {
          // Stream disabled.
        };
      }
      return channel.attach({
        onChange,
        onInvalidation: () => {
          void queryClient.invalidateQueries({ queryKey: securityKeys.all });
        },
      });
    },
    [enabled, channel, queryClient],
  );
  return useSyncExternalStore(
    subscribe,
    enabled ? channel.getSnapshot : getServerSnapshot,
    getServerSnapshot,
  );
}

export function describeSecurityFrame(frame: SecurityStreamFrame): string {
  const target = frame.identifier ?? frame.entity;
  return `${frame.projectSlug}: ${target} ${frame.action}`;
}
