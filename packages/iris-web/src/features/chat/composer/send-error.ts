import { triggerSendErrorHaptic } from "#src/features/mobile/haptics.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { saveDraft } from "#src/sync/drafts-db.ts";
import {
  dispatchRestoreDraft,
  type RestoreDraftDetail,
} from "#src/sync/restore-draft.ts";

export function restoreFailedSendDraft(draft: RestoreDraftDetail): void {
  if (draft.text !== "") void saveDraft(draft.sessionId, draft.text);
  dispatchRestoreDraft(draft);
  announceStatus("Failed to send message — draft restored.", "assertive");
  triggerSendErrorHaptic();
}
