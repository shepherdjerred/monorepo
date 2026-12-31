import { useRef } from "react";
import type { Drafts } from "./use-save.ts";

function count(items: number, one: string, many = one): string {
  return `${String(items)} ${items === 1 ? one : many}`;
}

/** What became of the last save, such as "2 saved, 1 couldn't be changed". */
function summaryOf(drafts: Drafts): string {
  const states = drafts.lastSaved.map((key) => drafts.stateOf(key).kind);
  const total = (kind: string) =>
    states.filter((state) => state === kind).length;
  const parts = [
    [total("saved"), "saved"],
    [total("waiting"), "waiting for Minecraft"],
    [total("refused"), "couldn't be changed"],
  ] as const;
  const text = parts
    .filter(([items]) => items > 0)
    .map(([items, label]) => count(items, label))
    .join(", ");
  return text === "" ? "No changes to save" : text;
}

function ask(event: BeforeUnloadEvent) {
  event.preventDefault();
}

/** Asks before the page is left, until the cleanup it returns. */
function askBeforeLeaving() {
  addEventListener("beforeunload", ask);
  return () => {
    removeEventListener("beforeunload", ask);
  };
}

export function SaveBar({
  drafts,
  saving,
  failed,
}: {
  readonly drafts: Drafts;
  readonly saving: boolean;
  readonly failed: boolean;
}) {
  const save = useRef<HTMLButtonElement>(null);
  const dirty = drafts.unsaved > 0;
  return (
    <div className="accountSaveBar" ref={dirty ? askBeforeLeaving : null}>
      <p role="status">
        {saving
          ? "Saving…"
          : failed && dirty
            ? "Couldn't save. Your changes are still here."
            : dirty
              ? count(drafts.unsaved, "change not saved", "changes not saved")
              : summaryOf(drafts)}
      </p>
      {dirty && !saving ? (
        <button
          type="button"
          className="accountButton"
          onClick={() => {
            drafts.undo();
            // This button goes away, so the focus moves to its neighbour.
            save.current?.focus();
          }}
        >
          Undo
        </button>
      ) : null}
      {/* Not `disabled`, which would drop the focus while saving. */}
      <button
        ref={save}
        type="submit"
        className="accountButton accountPrimary"
        aria-disabled={!dirty || saving}
      >
        Save
      </button>
    </div>
  );
}
