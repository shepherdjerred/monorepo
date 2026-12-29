import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import {
  collectHtmlRevisions,
  type HtmlArtifactRevision,
} from "#src/features/workbench/workbench-context.tsx";
import { VIRTUALIZE_AT } from "#src/sync/transcript-scroll.ts";
import { isHtmlAttachment } from "#src/sync/uploads.ts";

const EMPTY_HTML_REVISIONS: readonly HtmlArtifactRevision[] = [];
type StickyVirtualMode = "empty" | "plain" | "virtual";

const htmlRevisionsCache = new Map<
  string,
  { readonly sig: string; readonly revisions: readonly HtmlArtifactRevision[] }
>();
const stickyVirtualModes = new Map<string, StickyVirtualMode>();
const noopUnsubscribe = () => {
  /* stickyVirtualModes transitions only preserve the current render outcome */
};
const subscribeStickyVirtual = () => noopUnsubscribe;

function buildHtmlRevisionSignature(
  sessionId: string,
  entries: readonly ActiveBranchEntry[],
): string {
  const keys: string[] = [];
  for (const { message } of entries) {
    for (const part of message.parts) {
      if (part.type === "file" && isHtmlAttachment(part.mediaType, part.name)) {
        keys.push(
          `${message.id}\0${part.blobRef}\0${part.caption ?? part.name}`,
        );
      }
    }
  }
  return keys.length === 0 ? "" : `${sessionId}\n${keys.join("\n")}`;
}

function resolveStableHtmlRevisions(
  sessionId: string,
  entries: readonly ActiveBranchEntry[],
): readonly HtmlArtifactRevision[] {
  const sig = buildHtmlRevisionSignature(sessionId, entries);
  if (sig === "") return EMPTY_HTML_REVISIONS;
  const cached = htmlRevisionsCache.get(sessionId);
  if (cached?.sig === sig) return cached.revisions;
  const revisions = collectHtmlRevisions(sessionId, entries);
  if (htmlRevisionsCache.size >= 32) {
    const oldestKey = htmlRevisionsCache.keys().next().value;
    if (oldestKey !== undefined) htmlRevisionsCache.delete(oldestKey);
  }
  htmlRevisionsCache.set(sessionId, { sig, revisions });
  return revisions;
}

export function useStableHtmlRevisions(
  sessionId: string,
  entries: readonly ActiveBranchEntry[],
): readonly HtmlArtifactRevision[] {
  return useMemo(
    () => resolveStableHtmlRevisions(sessionId, entries),
    [sessionId, entries],
  );
}

export function useStickyVirtualization(
  sessionId: string,
  entries: readonly ActiveBranchEntry[],
  isStreaming: boolean,
): boolean {
  const instanceId = useId();
  const key = `${instanceId}\0${sessionId}`;
  const mode = useSyncExternalStore<StickyVirtualMode>(
    subscribeStickyVirtual,
    () => stickyVirtualModes.get(key) ?? "empty",
    () => "empty",
  );
  const latestRole = entries.at(-1)?.message.role;
  const shouldVirtualize =
    entries.length > 0 &&
    (mode === "virtual" ||
      (entries.length > VIRTUALIZE_AT &&
        (mode !== "plain" || (!isStreaming && latestRole !== "user"))));
  const nextMode: StickyVirtualMode = shouldVirtualize
    ? "virtual"
    : mode === "empty" && entries.length > 0
      ? "plain"
      : mode;
  useEffect(() => {
    if (nextMode !== "empty") stickyVirtualModes.set(key, nextMode);
    return () => {
      stickyVirtualModes.delete(key);
    };
  }, [key, nextMode]);
  return shouldVirtualize;
}
