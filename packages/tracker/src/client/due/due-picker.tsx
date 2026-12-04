import { useRef } from "react";
import { Popover } from "@shepherdjerred/console-ui";
import { localToday, type CalendarDay } from "./dates.ts";
import {
  createPopupStore,
  pageScope,
  type PopupEntry,
} from "#client/controls/popup-store.ts";
import { deferred } from "#client/ui/lazy.ts";
import { notifyError } from "#client/ui/toast.ts";

/**
 * The picker's panel, its month grid and the date parser are not needed
 * for the first paint, so they load when a due date control is approached.
 */
export const duePanel = deferred(() => import("./due-panel.tsx"));

/** What a due date picker edits; callers bind `pick` to issues or a form. */
export type DuePickerRequest = {
  anchor: HTMLElement;
  /** The accessible name of the popup, e.g. "Due date of AI-12". */
  title: string;
  value: CalendarDay | null;
  pick: (day: CalendarDay | null) => void;
};

type Open = PopupEntry<DuePickerRequest>;
const pickers = createPopupStore<DuePickerRequest>();

/** Open the one due date picker at `anchor`, once its code is here. */
export function openDuePicker(request: DuePickerRequest) {
  void (async () => {
    try {
      await duePanel.load();
    } catch {
      notifyError("The date picker could not load. Check the connection.");
      return;
    }
    pickers.open(request);
  })();
}

/** console-ui's `Popover` at the control it was opened from. */
function DuePopover({ entry }: { entry: Open }) {
  const { request } = entry;
  const input = useRef<HTMLInputElement>(null);
  const Panel = duePanel.current?.DuePanel;
  if (Panel === undefined) {
    throw new Error("The due date panel opened before it loaded");
  }
  const close = () => {
    pickers.close(entry.id);
  };
  return (
    <Popover
      anchor={request.anchor}
      label={request.title}
      size="xl"
      open={entry.open}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
      onOpenChangeComplete={(open) => {
        if (!open) {
          pickers.forget(entry.id);
        }
      }}
      initialFocus={input}
    >
      <Panel
        value={request.value}
        today={localToday()}
        clearable
        wide
        label={request.title}
        inputRef={input}
        onPick={(day) => {
          request.pick(day);
          close();
        }}
      />
    </Popover>
  );
}

/** Renders the due date picker when it was opened within this host's scope. */
export function DuePickerHost({ scope = pageScope }: { scope?: string }) {
  const entry = pickers.useEntry(scope);
  return entry === undefined ? null : (
    <DuePopover key={entry.id} entry={entry} />
  );
}
