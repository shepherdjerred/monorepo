import type {
  QuestionItem,
  QuestionOption,
} from "@shepherdjerred/iris-protocol/interactive";
import { Check } from "lucide-react";
import { useId, useRef, type KeyboardEvent, type RefObject } from "react";
import type { QuestionDraft } from "#src/features/chat/interactive/interactive-helpers.ts";

function OptionBadgeContent(props: {
  readonly index: number;
  readonly selected: boolean;
  readonly multiSelect: boolean;
}) {
  const { index, selected, multiSelect } = props;
  if (selected) {
    return multiSelect ? (
      <Check size={12} strokeWidth={2.75} />
    ) : (
      <span className="iris-question-radio-dot" />
    );
  }
  if (index < 9) {
    return <span className="iris-ic-tabular">{String(index + 1)}</span>;
  }
  return null;
}

function OptionButton(props: {
  readonly option: QuestionOption;
  readonly index: number;
  readonly selected: boolean;
  readonly multiSelect: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly buttonRef?: (el: HTMLButtonElement | null) => void;
}) {
  const { option, index, selected, multiSelect, disabled } = props;
  const descId = useId();
  const hasDesc = option.description !== undefined && option.description !== "";

  return (
    <button
      ref={props.buttonRef}
      type="button"
      role={multiSelect ? "checkbox" : "radio"}
      aria-checked={selected}
      aria-describedby={hasDesc ? descId : undefined}
      className="iris-question-option"
      data-selected={selected ? "true" : "false"}
      data-kind={multiSelect ? "checkbox" : "radio"}
      disabled={disabled}
      onClick={props.onSelect}
      onKeyDown={props.onKeyDown}
    >
      <span className="iris-question-badge iris-ic-fixed" aria-hidden="true">
        <OptionBadgeContent
          index={index}
          selected={selected}
          multiSelect={multiSelect}
        />
      </span>
      <span className="iris-ic-col iris-ic-grow">
        <span className="iris-ic-row iris-ic-between">
          <span className="iris-question-option-label">{option.label}</span>
          {option.recommended ? (
            <span className="iris-question-rec iris-ic-fixed">Recommended</span>
          ) : null}
        </span>
        {hasDesc ? (
          <span id={descId} className="iris-ic-muted">
            {option.description}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function OtherOptionInput(props: {
  readonly item: QuestionItem;
  readonly draft: QuestionDraft;
  readonly isLastStep: boolean;
  readonly disabled: boolean;
  readonly onChangeText: (text: string) => void;
}) {
  const { item, draft, isLastStep, disabled, onChangeText } = props;
  const active = item.multiSelect
    ? draft.otherText.trim() !== ""
    : draft.useOther && draft.otherText.trim() !== "";

  return (
    <input
      type="text"
      className="iris-ic-input iris-question-other"
      aria-label="Custom answer"
      placeholder="Or type a custom answer…"
      data-active={active ? "true" : "false"}
      value={draft.otherText}
      maxLength={1000}
      enterKeyHint={isLastStep ? "done" : "next"}
      disabled={disabled}
      onChange={(event) => {
        onChangeText(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing && event.key === "Enter") {
          event.preventDefault();
        }
      }}
    />
  );
}

export function QuestionItemBlock(props: {
  readonly item: QuestionItem;
  readonly index: number;
  readonly total: number;
  readonly draft: QuestionDraft;
  readonly isLastStep: boolean;
  readonly disabled: boolean;
  readonly promptRef?: RefObject<HTMLLegendElement | null> | undefined;
  readonly onPickOption: (optionId: string) => void;
  readonly onChangeOther: (text: string) => void;
}) {
  const {
    item,
    index,
    total,
    draft,
    isLastStep,
    disabled,
    promptRef,
    onPickOption,
  } = props;
  const promptId = useId();
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleRadioArrow = (
    optIndex: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (item.multiSelect) return;
    const isNext = event.key === "ArrowDown" || event.key === "ArrowRight";
    const isPrev = event.key === "ArrowUp" || event.key === "ArrowLeft";
    if (!isNext && !isPrev) return;
    event.preventDefault();
    const count = item.options.length;
    const nextIdx = isNext
      ? (optIndex + 1) % count
      : (optIndex - 1 + count) % count;
    const target = item.options[nextIdx];
    if (target === undefined) return;
    onPickOption(target.id);
    optionRefs.current[nextIdx]?.focus();
  };

  return (
    <fieldset className="iris-question-item iris-ic-col">
      <legend
        ref={promptRef}
        id={promptId}
        tabIndex={-1}
        className="iris-question-prompt"
      >
        {total > 1 ? (
          <span className="iris-ic-muted iris-ic-tabular">
            {String(index + 1)}.
          </span>
        ) : null}
        <span>{item.question}</span>
        {item.multiSelect ? (
          <span className="iris-ic-muted">Select all that apply</span>
        ) : null}
      </legend>
      <div
        className="iris-ic-col"
        role={item.multiSelect ? "group" : "radiogroup"}
        aria-labelledby={promptId}
      >
        {item.options.map((opt, optIndex) => (
          <OptionButton
            key={opt.id}
            option={opt}
            index={optIndex}
            selected={draft.selectedOptionIds.includes(opt.id)}
            multiSelect={item.multiSelect}
            disabled={disabled}
            onSelect={() => {
              onPickOption(opt.id);
            }}
            onKeyDown={(event) => {
              handleRadioArrow(optIndex, event);
            }}
            buttonRef={(el) => {
              optionRefs.current[optIndex] = el;
            }}
          />
        ))}
      </div>
      {item.allowOther ? (
        <OtherOptionInput
          item={item}
          draft={draft}
          isLastStep={isLastStep}
          disabled={disabled}
          onChangeText={props.onChangeOther}
        />
      ) : null}
    </fieldset>
  );
}
