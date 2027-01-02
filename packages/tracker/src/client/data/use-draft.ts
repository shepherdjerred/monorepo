import { useCallback, useState, useSyncExternalStore } from "react";
import { drafts, type Draft, type SendMark } from "./drafts.ts";
import {
  mayStillLand,
  settleMs,
  settlePending,
  type Pending,
} from "./pending-drafts.ts";
import { notify } from "#client/ui/toast.ts";

/** How a form recognises, after a reload, whether what it sent was saved. */
export type Reconcile = SendMark & {
  /**
   * Whether the server holds the pending text; undefined until the server's
   * copy has loaded.
   */
  saved: ((pending: Pending) => boolean) | undefined;
  /** Fetch the server's copy again, for a send that may still be landing. */
  recheck: () => Promise<unknown>;
  /** What to tell the reader when unsent text is put back. */
  notice?: string;
};

type State = {
  readonly draft: Draft;
  /** Sent text whose fate is not known yet; the field waits on it. */
  readonly held: Pending | undefined;
  /** Whether a recently-sent draft may still be landing on the server. */
  readonly landing: boolean;
  /** The field holds text that was put back after an unanswered send. */
  readonly restored: boolean;
};

function createDraftController(key: string, initialBaseline: string) {
  const held = drafts.pending(key);
  let state: State =
    held === undefined
      ? {
          draft: drafts.read(key) ?? {
            text: initialBaseline,
            attachments: [],
          },
          held: undefined,
          landing: false,
          restored: false,
        }
      : {
          draft: { text: initialBaseline, attachments: [] },
          held,
          landing: mayStillLand(held, Date.now()),
          restored: false,
        };
  let noticed = false;
  let landingTimer: ReturnType<typeof setTimeout> | undefined;
  let landingStarted = false;
  let rechecking = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setState = (next: State) => {
    state = next;
    emit();
  };

  const clearLandingTimer = () => {
    if (landingTimer !== undefined) {
      clearTimeout(landingTimer);
      landingTimer = undefined;
      landingStarted = false;
    }
  };

  const subscribe = (
    listener: () => void,
    options: {
      readonly decision: "wait" | "drop" | "restore";
      readonly baseline: string;
      readonly notice: string | undefined;
      readonly recheck: () => Promise<unknown>;
    },
  ) => {
    listeners.add(listener);
    if (!rechecking && state.held !== undefined) {
      if (options.decision !== "wait") {
        clearLandingTimer();
        const draft = drafts.settle(key, options.decision, options.baseline);
        const next = draft ?? { text: options.baseline, attachments: [] };
        setState({
          draft: next,
          held: undefined,
          landing: false,
          restored: draft !== undefined,
        });
        if (!noticed && draft !== undefined && options.notice !== undefined) {
          noticed = true;
          notify(options.notice);
        }
      } else if (!landingStarted && state.landing) {
        landingStarted = true;
        const delay = Math.max(0, settleMs - (Date.now() - state.held.sentAt));
        landingTimer = setTimeout(() => {
          landingTimer = undefined;
          rechecking = true;
          void (async () => {
            try {
              await options.recheck();
            } finally {
              rechecking = false;
            }
            if (state.landing) {
              setState({ ...state, landing: false });
            }
          })();
        }, delay);
      }
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) clearLandingTimer();
    };
  };

  const show = (draft: Draft, restored = false) => {
    setState({ draft, held: undefined, landing: false, restored });
  };

  const save = (change: (current: Draft) => Draft, baseline: string) => {
    // Typing over text whose fate is being checked would lose one of them.
    if (state.held !== undefined) {
      return;
    }
    const next = change(state.draft);
    show(next, state.restored);
    drafts.write(key, next, baseline);
  };

  const send = async <T extends { ok: true } | { ok: false; error: unknown }>(
    run: (sent: Draft) => Promise<T>,
    options: {
      readonly baseline: string;
      readonly shown: string;
      readonly reconcile: Reconcile;
    },
  ) => {
    const sent = state.draft;
    const during = { text: options.shown, attachments: [] };
    show(during);
    const { outcome, fate } = await drafts.send(key, sent, {
      baseline: options.baseline,
      mark: {
        kind: options.reconcile.kind,
        subject: options.reconcile.subject,
      },
      run: () => run(sent),
    });
    if (fate === "refused") {
      show(sent);
    }
    if (fate === "unknown") {
      // No answer came: it may be saved all the same. Look before deciding.
      landingStarted = true;
      rechecking = true;
      setState({
        draft: during,
        held: drafts.pending(key),
        landing: true,
        restored: false,
      });
      try {
        await options.reconcile.recheck();
      } finally {
        rechecking = false;
      }
      setState({ ...state, landing: false });
    }
    return outcome;
  };

  return {
    getSnapshot: () => state,
    subscribe,
    show,
    save,
    send,
  };
}

/**
 * A text field whose unsent content survives navigation and reloads. `key`
 * names the form; `baseline` is the text it shows when nothing was typed.
 *
 * Text whose send got no answer, because the page unloaded or the connection
 * dropped, is neither shown nor lost: once the server's copy is known it is
 * dropped if it was saved and put back, with a notice, if it was not. It is
 * never sent again by itself.
 */
export function useDraft(key: string, baseline: string, reconcile: Reconcile) {
  const [controller] = useState(() => createDraftController(key, baseline));
  const snapshot = controller.getSnapshot();
  const decision =
    snapshot.held === undefined
      ? "wait"
      : settlePending(reconcile.saved?.(snapshot.held), snapshot.landing);
  const hasHeld = snapshot.held !== undefined;
  const activeRecheck = hasHeld ? reconcile.recheck : undefined;
  const activeNotice = hasHeld ? reconcile.notice : undefined;
  const subscribe = useCallback(
    (listener: () => void) =>
      controller.subscribe(listener, {
        decision,
        baseline,
        notice: activeNotice,
        recheck: activeRecheck ?? (() => Promise.resolve()),
      }),
    [controller, decision, baseline, activeNotice, activeRecheck],
  );
  const state = useSyncExternalStore(subscribe, controller.getSnapshot);
  const { draft } = state;
  return {
    text: draft.text,
    attachments: draft.attachments,
    /** Whether this field restored or holds unsent content. */
    dirty: draft.text !== baseline || draft.attachments.length > 0,
    /** The field is waiting to learn whether what it last sent was saved. */
    checking: state.held !== undefined,
    /** Unsent text was just put back; an editor should open on it. */
    restored: state.restored,
    setText: (text: string) => {
      controller.save((current) => ({ ...current, text }), baseline);
    },
    addAttachments: (ids: string[]) => {
      controller.save(
        (current) => ({
          ...current,
          attachments: [...current.attachments, ...ids],
        }),
        baseline,
      );
    },
    /**
     * Send what the field holds. It stops being a draft at once and the
     * field shows `shown` while the request runs; only a refused send brings
     * the draft back, to the field and to storage.
     */
    send: <T extends { ok: true } | { ok: false; error: unknown }>(
      run: (sent: Draft) => Promise<T>,
      shown = baseline,
    ) => controller.send(run, { baseline, shown, reconcile }),
    /** Forget the draft: after a successful submit or an explicit discard. */
    reset: (text = baseline) => {
      controller.show({ text, attachments: [] });
      drafts.clear(key);
    },
  };
}
