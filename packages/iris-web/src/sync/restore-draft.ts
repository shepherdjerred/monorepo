import { z } from "zod";
import {
  UploadedAttachmentSchema,
  type ComposerAttachment,
} from "#src/sync/uploads.ts";

export const RESTORE_DRAFT_EVENT = "iris:restore-draft";
export type RestoreDraftDetail = {
  readonly sessionId: string;
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
};
const DraftEventSchema = z.object({
  sessionId: z.string(),
  text: z.string(),
  attachments: z.array(UploadedAttachmentSchema).default([]),
});
const restorePayloads = new WeakMap<Event, RestoreDraftDetail>();
export const pendingRestoredText = new Map<string, string>();
export const pendingRestoredFiles = new Map<
  string,
  readonly ComposerAttachment[]
>();
export const composerBusyListeners = new Set<
  (sid: string, busy: boolean) => void
>();

export function setComposerExternalBusy(sid: string, busy: boolean): void {
  for (const fn of composerBusyListeners) fn(sid, busy);
}
export function dispatchRestoreDraft(detail: RestoreDraftDetail): void {
  if (detail.text !== "")
    pendingRestoredText.set(detail.sessionId, detail.text);
  if (detail.attachments.length > 0)
    pendingRestoredFiles.set(detail.sessionId, detail.attachments);
  if (typeof globalThis.dispatchEvent !== "function") return;
  const ev = new CustomEvent(RESTORE_DRAFT_EVENT, { detail });
  restorePayloads.set(ev, detail);
  globalThis.dispatchEvent(ev);
}
export function readRestoreDraft(ev: Event): RestoreDraftDetail | null {
  const known = restorePayloads.get(ev);
  if (known !== undefined) return known;
  const p =
    ev instanceof CustomEvent ? DraftEventSchema.safeParse(ev.detail) : null;
  return p?.success === true ? p.data : null;
}
export function listenRestoreDraft(
  sid: string,
  onRestore: (detail: RestoreDraftDetail) => void,
): () => void {
  const handler = (ev: Event) => {
    const d = readRestoreDraft(ev);
    if (d?.sessionId === sid) onRestore(d);
  };
  globalThis.addEventListener(RESTORE_DRAFT_EVENT, handler);
  return () => {
    globalThis.removeEventListener(RESTORE_DRAFT_EVENT, handler);
  };
}
