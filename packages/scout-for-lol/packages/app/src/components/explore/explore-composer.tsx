import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useSelector } from "@tanstack/react-form";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ExploreMentionCandidate } from "@scout-for-lol/data";
import {
  AskBarFrame,
  AskSendButton,
} from "@scout-for-lol/design-system/domain/ask/ask-bar-frame";
import { ExploreMentionPicker } from "#src/components/explore/transcript/explore-mention-picker.tsx";
import type { ArrivingDraft } from "#src/hooks/use-explore-drafts.ts";
import { addExploreDraft } from "#src/lib/explore/explore-draft-link.ts";
import { useDebouncedValue } from "#src/hooks/use-debounced-value.ts";
import {
  activeMentionSpan,
  applyMention,
  mergeMentionCandidates,
  staticMentionCandidates,
} from "#src/lib/explore/explore-mentions.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  focusFirstInvalid,
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { ExploreQuestionFormSchema } from "#src/lib/form-schemas.ts";
import {
  AttachImages,
  ComposerImageStrip,
  useComposerImages,
} from "#src/components/explore/explore-composer-images.tsx";
import { imageFiles } from "#src/lib/explore/explore-attachments.ts";

/**
 * Keep in step with `max-height` on `textarea.scout-ask__input`: the height is
 * set from the content here, and the stylesheet stops it at the same ceiling.
 */
const MAX_COMPOSER_HEIGHT_PX = 200;

/** Enough to choose from without the popover becoming its own scroll region. */
const MAX_MENTION_SUGGESTIONS = 8;

function useResettingIndex(resetKey: string): {
  index: number;
  step: (delta: number, count: number) => void;
} {
  const [state, setState] = useState({ key: resetKey, index: 0 });
  const index = state.key === resetKey ? state.index : 0;
  const step = (delta: number, count: number): void => {
    setState((prev) => {
      const current = prev.key === resetKey ? prev.index : 0;
      return {
        key: resetKey,
        index: (current + delta + count) % count,
      };
    });
  };
  return { index, step };
}

/**
 * The ask box. Owns its own draft so keystrokes re-render this leaf, not the
 * page (and with it the whole transcript).
 */
export function ExploreComposer(props: {
  /** True while a turn is streaming — disables input, swaps Ask for Stop. */
  active: boolean;
  /** Temporarily prevents submission without presenting a Stop action. */
  disabled?: boolean;
  /** Question handed back by a failed turn, adopted into an empty box. */
  restoredDraft: string | null;
  /** Words another page sent, to finish and send from here. */
  arrivingDraft?: ArrivingDraft;
  /** The question, and the ids of the images uploaded with it. */
  /** Resolves true once the question was accepted. */
  onAsk: (
    question: string,
    attachmentIds: readonly string[],
  ) => Promise<boolean>;
  onStop: () => void;
  placeholder: string;
  /** Beside the send button: the model picker, for those who have one. */
  settings?: ReactNode;
}) {
  const { active, disabled = false, restoredDraft, onAsk, onStop } = props;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const images = useComposerImages();
  const hasAttachments = images.images.length > 0 || images.notice !== null;
  const blocked = disabled || images.uploading || images.failed;
  const form = useScoutForm({
    defaultValues: { question: "" },
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: ExploreQuestionFormSchema },
    onSubmit: ({ value }) => {
      if (active || blocked) return;
      const parsed = ExploreQuestionFormSchema.safeParse(value);
      if (!parsed.success) return;
      const attachmentIds = images.readyIds;
      form.reset({ question: "" });
      // The images stay until the question is accepted: a refused start
      // (rate limit, busy conversation, outage) keeps them for the retry.
      void (async () => {
        if (await onAsk(parsed.data.question, attachmentIds))
          images.release(attachmentIds);
      })();
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const question = useSelector(form.store, (state) => state.values.question);

  // ── `@` mentions ────────────────────────────────────────────────────────
  // The picker exists because `player('…')` refuses an ambiguous name outright
  // and the model otherwise burns a `resolve_player` round trip guessing.
  // Choosing from the list inserts a form that resolves to exactly one person.
  const trpc = useTRPC();
  const listId = useId();
  const optionId = (index: number): string =>
    `${listId}-option-${String(index)}`;
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const span = active || disabled ? null : activeMentionSpan(question, caret);
  const rawQuery = span?.query ?? "";
  // Keyed on rawQuery so a narrowed query never leaves the highlight past the
  // end of a shorter list.
  const { index: activeIndex, step: stepActiveIndex } =
    useResettingIndex(rawQuery);
  const open = span !== null && rawQuery.length > 0 && dismissed !== rawQuery;
  const debouncedQuery = useDebouncedValue(rawQuery);
  const playerSearch = useQuery(
    trpc.explore.searchPlayers.queryOptions(
      { query: debouncedQuery },
      {
        // Two characters before touching the lake: this is a DuckDB scan, not
        // a Postgres index lookup, and a single letter matches most of it.
        enabled: open && debouncedQuery.length >= 2,
        placeholderData: keepPreviousData,
      },
    ),
  );
  // Static catalogs answer on the first keystroke while the player lookup is
  // still in flight, so the list is never empty while it waits.
  // Player results are dropped while they belong to an older query: the
  // debounce leaves `debouncedQuery` behind for 250ms and `keepPreviousData`
  // keeps serving the previous response after that, so merging them
  // unconditionally let the picker highlight — and insert — a player unrelated
  // to the text currently after the `@`. The static catalogs are derived from
  // `rawQuery` and are always current, so the list does not go empty.
  const playersAreCurrent =
    rawQuery === debouncedQuery && !playerSearch.isPlaceholderData;
  const candidates = open
    ? mergeMentionCandidates(
        playersAreCurrent ? (playerSearch.data ?? []) : [],
        staticMentionCandidates(rawQuery),
        MAX_MENTION_SUGGESTIONS,
      )
    : [];

  const syncCaret = (element: HTMLTextAreaElement): void => {
    setCaret(element.selectionStart);
  };

  /**
   * Keys the picker owns while it is open.
   *
   * Returns whether it handled the event. Enter matters most: with a
   * suggestion highlighted it means "take it", not "send a half-typed
   * question".
   */
  const handlePickerKey = (
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ): boolean => {
    if (!open || candidates.length === 0) {
      return false;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      stepActiveIndex(event.key === "ArrowDown" ? 1 : -1, candidates.length);
      return true;
    }
    if (event.key === "Escape") {
      // Dismiss this query only. Re-opening on the next keystroke would make
      // Escape useless; dismissing forever would make it unrecoverable
      // without deleting the `@`.
      event.preventDefault();
      setDismissed(rawQuery);
      return true;
    }
    if (event.key !== "Enter" && event.key !== "Tab") {
      return false;
    }
    const candidate = candidates[activeIndex];
    if (candidate === undefined) {
      return false;
    }
    event.preventDefault();
    choose(candidate);
    return true;
  };

  const choose = (candidate: ExploreMentionCandidate): void => {
    const textarea = textareaRef.current;
    if (span === null || textarea === null) return;
    const next = applyMention(question, span, candidate.insertText);
    form.setFieldValue("question", next.text);
    setDismissed(null);
    // The value lands on the next render, so the caret is placed after it —
    // otherwise the browser puts it at the end of the old text.
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  // Grow the composer with its content instead of scrolling a fixed box.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${String(
      Math.min(textarea.scrollHeight, MAX_COMPOSER_HEIGHT_PX),
    )}px`;
  }, [question]);

  // Escape stops the turn. Window-level because the textarea is disabled
  // while a turn runs and a disabled control receives no keydown; the
  // `defaultPrevented` guard defers to Radix dialogs, whose own Escape
  // closes the dialog without also killing the turn.
  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return;
      }
      if (event.key === "Escape") {
        onStop();
      }
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [active, onStop]);

  const acceptingInput = !active && !disabled;
  useFocusAfterTurn(textareaRef, active);
  useComposerDrafts({
    textareaRef,
    change: (update) => {
      form.setFieldValue("question", update);
    },
    ready: acceptingInput,
    restored: restoredDraft,
    arriving: props.arrivingDraft,
  });

  return (
    <form.AppForm>
      <AskBarFrame
        ref={formElement}
        className="w-full text-left"
        disabled={disabled}
        aria-busy={active}
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
        // Close the suggestions when focus moves somewhere else. Moving within
        // the box, which picking a row does, is not leaving it, and neither is
        // switching to another window, which moves focus to nothing.
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (open && next !== null && !event.currentTarget.contains(next))
            setDismissed(rawQuery);
        }}
        // Screenshots arrive by paste or drop as often as by the picker. A
        // paste lands in the textarea and bubbles here, and a drop anywhere on
        // the box counts.
        onPaste={(event) => {
          const pasted = imageFiles(event.clipboardData.files);
          if (!acceptingInput || pasted.length === 0) return;
          event.preventDefault();
          images.add(pasted);
        }}
        onDragOver={(event) => {
          if (carriesFiles(event)) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          if (acceptingInput) images.add(imageFiles(event.dataTransfer.files));
        }}
        attachments={
          hasAttachments ? (
            <ComposerImageStrip
              images={images.images}
              notice={images.notice}
              onRemove={images.remove}
            />
          ) : undefined
        }
        actions={
          <ComposerActions
            active={active}
            disabled={disabled}
            sendDisabled={blocked || question.trim().length === 0}
            settings={props.settings}
            onAttach={images.add}
            onStop={onStop}
          />
        }
      >
        <ExploreMentionPicker
          id={listId}
          candidates={candidates}
          activeIndex={activeIndex}
          loading={playerSearch.isFetching}
          optionId={optionId}
          onSelect={choose}
        />
        {/*
          The combobox wrapper, rather than the textarea itself: ARIA allows
          `role="combobox"` on a single-line input, not on a textarea, and
          `aria-expanded` is not supported on the textarea's implicit `textbox`
          either. Naming the container instead keeps the whole pattern legal —
          the container owns the expanded state and points at the listbox,
          while the textarea keeps the two attributes a textbox does support,
          `aria-autocomplete` and `aria-activedescendant`.
        */}
        <div
          className="min-w-0"
          role="combobox"
          aria-label="Question"
          aria-expanded={open && candidates.length > 0}
          aria-controls={listId}
        >
          <form.AppField name="question">
            {(field) => (
              <field.TextareaField
                id="explore-question"
                label={<span className="sr-only">Question</span>}
                fieldClassName="min-w-0 !gap-0"
                ref={textareaRef}
                rows={1}
                maxLength={2000}
                className="scout-ask__input !min-h-7 !resize-none !border-0 !bg-transparent !p-0 !text-base sm:!text-lg !leading-7 placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap !shadow-none !outline-none"
                onKeyDown={(event) => {
                  // Committing an IME candidate fires Enter with isComposing
                  // set; sending then would submit half-converted text.
                  if (event.nativeEvent.isComposing) return;
                  if (handlePickerKey(event)) return;
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                onKeyUp={(event) => {
                  syncCaret(event.currentTarget);
                }}
                onClick={(event) => {
                  syncCaret(event.currentTarget);
                }}
                aria-autocomplete="list"
                {...(open && candidates.length > 0
                  ? { "aria-activedescendant": optionId(activeIndex) }
                  : {})}
                placeholder={props.placeholder}
                autoComplete="off"
                disabled={active || disabled}
                required
              />
            )}
          </form.AppField>
        </div>
      </AskBarFrame>
    </form.AppForm>
  );
}

/** Keeps the cursor in the box from one question to the next. */
function useFocusAfterTurn(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  active: boolean,
): void {
  // Disabling the textarea when a turn starts blurs it to the document body;
  // hand focus back when the turn ends so the next question needs no mouse.
  const wasActiveRef = useRef(false);
  useEffect(() => {
    if (active) {
      wasActiveRef.current = true;
      return;
    }
    if (wasActiveRef.current) {
      wasActiveRef.current = false;
      textareaRef.current?.focus();
    }
  }, [active, textareaRef]);
}

/** Puts text into the ask box that the reader did not type there just now. */
function useComposerDrafts(input: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Changes the question given what is in the box. */
  readonly change: (update: (current: string) => string) => void;
  /** False while the box cannot be typed in, and so cannot take focus. */
  readonly ready: boolean;
  readonly restored: string | null;
  readonly arriving: ArrivingDraft | undefined;
}): void {
  const { textareaRef, ready, restored } = input;
  const change = useEffectEvent(input.change);

  // Adopt a restored draft only into an empty box — a user who already
  // started retyping is never clobbered.
  useEffect(() => {
    if (restored === null) return;
    change((current) => (current.length === 0 ? restored : current));
  }, [restored]);

  // Words from another page, once the box can be typed in.
  const arriving = input.arriving?.text ?? null;
  const onTaken = input.arriving?.onTaken;
  const takenRef = useRef(false);
  useEffect(() => {
    if (arriving !== null) {
      if (!ready || takenRef.current) return;
      takenRef.current = true;
      change((current) => addExploreDraft(current, arriving));
      void onTaken?.();
      return;
    }
    if (!takenRef.current) return;
    takenRef.current = false;
    // Only now: arriving on a page moves focus to its heading, and that is
    // over once the history entry has been replaced.
    const textarea = textareaRef.current;
    textarea?.focus();
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [arriving, onTaken, ready, textareaRef]);
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

/** The end of the row: settings, images, and send or stop. */
function ComposerActions(props: {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly sendDisabled: boolean;
  readonly settings: ReactNode;
  readonly onAttach: (files: File[]) => void;
  readonly onStop: () => void;
}) {
  if (props.active) return <AskSendButton onStop={props.onStop} />;
  return (
    <>
      {props.settings}
      <AttachImages disabled={props.disabled} onAdd={props.onAttach} />
      <AskSendButton disabled={props.sendDisabled} />
    </>
  );
}
