import { useId, useState, type SubmitEvent } from "react";
import { Chip } from "#src/components/surfaces/chip.tsx";
import { cn } from "#src/lib/cn.ts";
import { AskBarFrame, AskSendButton } from "./ask-bar-frame.tsx";

export type AskBarProps = {
  /** The input's accessible name: "Ask about your games". */
  label: string;
  /** Shown in the empty input; defaults to `label`. */
  placeholder?: string;
  /** Takes the trimmed question. Never called with an empty one. */
  onSubmit: (question: string) => void;
  /** Ready questions as chips. Picking one submits it. */
  suggestions?: readonly string[];
  /** The text, when the page controls it (with `onValueChange`). */
  value?: string;
  onValueChange?: (value: string) => void;
  maxLength?: number;
  disabled?: boolean;
  error?: string;
  align?: "start" | "center";
  className?: string;
};

/**
 * One line to ask Scout something. The text stays after a submit; a page that
 * wants it cleared controls `value`.
 */
export function AskBar({
  label,
  placeholder = label,
  onSubmit,
  suggestions = [],
  value,
  onValueChange,
  maxLength,
  disabled = false,
  error,
  align = "start",
  className,
}: AskBarProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const [ownText, setOwnText] = useState("");
  const text = value ?? ownText;

  function ask(question: string): void {
    const trimmed = question.trim();
    if (trimmed !== "" && !disabled) onSubmit(trimmed);
  }

  return (
    <div className={cn("scout-ask", className)} data-align={align}>
      <AskBarFrame
        disabled={disabled}
        invalid={error !== undefined}
        actions={<AskSendButton disabled={disabled} />}
        onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
          event.preventDefault();
          ask(text);
        }}
      >
        {/* A textarea so that a long placeholder wraps on a narrow screen;
            it still takes one line of text and sends on Enter. */}
        <textarea
          rows={1}
          className="scout-ask__input scout-ask__oneline"
          aria-label={label}
          aria-describedby={error === undefined ? undefined : errorId}
          aria-invalid={error === undefined ? undefined : true}
          placeholder={placeholder}
          name="question"
          value={text}
          maxLength={maxLength}
          disabled={disabled}
          enterKeyHint="send"
          autoComplete="off"
          onChange={(event) => {
            const typed = event.target.value.replaceAll(/[\r\n]+/g, " ");
            setOwnText(typed);
            onValueChange?.(typed);
          }}
          onKeyDown={(event) => {
            // Committing an IME candidate also presses Enter.
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
      </AskBarFrame>
      {error === undefined ? null : (
        <p className="scout-ask__error" id={errorId} role="alert">
          {error}
        </p>
      )}
      {suggestions.length === 0 ? null : (
        <ul className="scout-ask__suggestions" aria-label="Suggestions">
          {suggestions.map((suggestion) => (
            <li key={suggestion}>
              <Chip
                disabled={disabled}
                onClick={() => {
                  ask(suggestion);
                }}
              >
                {suggestion}
              </Chip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
