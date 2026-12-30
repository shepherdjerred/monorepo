import { Monitor, ShieldAlert } from "lucide-react";
import { useEffect, useRef } from "react";
import { announceStatus } from "#src/sync/announcer.ts";

export type MacOsPromptSummary = {
  readonly id: number;
  readonly owner: string;
  readonly title: string;
  readonly label: string;
};

export function useMacOsPromptAlerts(
  prompts: readonly MacOsPromptSummary[],
  onOpenKvm: () => void,
): void {
  const seenIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const activeIds = new Set(prompts.map((p) => p.id));
    for (const prev of seenIdsRef.current) {
      if (!activeIds.has(prev)) seenIdsRef.current.delete(prev);
    }
    const fresh = prompts.filter((p) => !seenIdsRef.current.has(p.id));
    if (fresh.length === 0) return;
    for (const item of fresh) seenIdsRef.current.add(item.id);

    const first = fresh[0];
    if (first === undefined) return;
    const msg = `macOS permission dialog waiting on jobs (${first.label}). Open Jobs Desktop to respond.`;
    announceStatus(msg, "assertive");

    if (
      typeof Notification === "function" &&
      Notification.permission === "granted" &&
      document.hidden
    ) {
      const note = new Notification("macOS prompt waiting on jobs", {
        body: `${first.label} — click to open Jobs Desktop in Iris.`,
        tag: `iris-macos-prompt-${String(first.id)}`,
      });
      note.addEventListener("click", () => {
        globalThis.focus();
        onOpenKvm();
      });
    }
  }, [prompts, onOpenKvm]);
}

export function MacOsPromptBanner({
  prompts,
  hasKvm,
  onOpenKvm,
}: {
  readonly prompts: readonly MacOsPromptSummary[];
  readonly hasKvm: boolean;
  readonly onOpenKvm: () => void;
}) {
  const first = prompts[0];
  if (first === undefined) return null;
  const extra = prompts.length - 1;
  const detail =
    first.title.trim() === ""
      ? `${first.label} (${first.owner})`
      : `${first.label}: ${first.title}`;

  return (
    <div
      className="iris-macos-prompt-banner"
      role="alert"
      aria-live="assertive"
    >
      <div className="iris-macos-prompt-copy">
        <span className="iris-macos-prompt-icon" aria-hidden="true">
          <ShieldAlert size={15} />
        </span>
        <div className="iris-macos-prompt-text">
          <strong>
            macOS approval window waiting on jobs
            {extra > 0 ? ` (+${String(extra)} more)` : ""}
          </strong>
          <span>{detail}</span>
        </div>
      </div>
      {hasKvm ? (
        <button
          type="button"
          className="iris-btn iris-btn-primary iris-btn-sm"
          onClick={onOpenKvm}
        >
          <Monitor size={13} aria-hidden="true" />
          Open Jobs Desktop
        </button>
      ) : null}
    </div>
  );
}
