import { Button, Field, Textarea } from "@shepherdjerred/console-ui";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

const MAX_AUTO_HEIGHT = 140;

type SharedComposerFormProps = {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly id: string;
  readonly label: string;
  readonly placeholder: string | undefined;
  readonly submitLabel: string;
  readonly body: string;
  readonly disabled: boolean;
  readonly onBodyChange: (value: string) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onSubmit: () => void;
  readonly onCancel?: (() => void) | undefined;
};

function CompactComposer({
  textareaRef,
  id,
  label,
  placeholder,
  submitLabel,
  body,
  disabled,
  onBodyChange,
  onKeyDown,
  onSubmit,
}: SharedComposerFormProps): React.JSX.Element {
  return (
    <form
      className="ar-composer ar-composer-compact"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <textarea
        ref={textareaRef}
        id={id}
        className="ar-composer-compact-input"
        aria-label={label}
        placeholder={placeholder ?? `${label}…`}
        rows={1}
        value={body}
        onChange={(event) => {
          onBodyChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <Button type="submit" variant="primary" disabled={disabled}>
        {submitLabel}
      </Button>
    </form>
  );
}

function CardComposer({
  textareaRef,
  id,
  label,
  placeholder,
  submitLabel,
  body,
  disabled,
  onBodyChange,
  onKeyDown,
  onSubmit,
  onCancel,
}: SharedComposerFormProps): React.JSX.Element {
  return (
    <form
      className="ar-composer ar-composer-card"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <textarea
        ref={textareaRef}
        id={id}
        className="ar-composer-card-input"
        aria-label={label}
        placeholder={placeholder ?? `${label}…`}
        rows={1}
        value={body}
        onChange={(event) => {
          onBodyChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="ar-composer-card-foot">
        <span className="ar-composer-hint" aria-hidden="true">
          ⌘↵ to send
        </span>
        <div className="ar-composer-actions">
          {onCancel === undefined ? null : (
            <Button onClick={onCancel}>Cancel</Button>
          )}
          <Button type="submit" variant="primary" disabled={disabled}>
            {submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}

/**
 * A comment box. Cmd/Ctrl+Enter sends (never while an IME is composing),
 * Escape cancels. Supports `hideLabel` (sleek card with aria-label) and
 * `compact` (single-row inline bar for Outline) while auto-growing smoothly.
 */
export function Composer({
  label,
  placeholder,
  submitLabel = "Comment",
  initial = "",
  autoFocus = false,
  hideLabel = false,
  compact = false,
  pending = false,
  textareaId,
  onSubmit,
  onCancel,
}: {
  readonly label: string;
  readonly placeholder?: string;
  readonly submitLabel?: string;
  readonly initial?: string;
  readonly autoFocus?: boolean;
  readonly hideLabel?: boolean;
  readonly compact?: boolean;
  readonly pending?: boolean;
  readonly textareaId?: string;
  readonly onSubmit: (body: string) => void;
  readonly onCancel?: (() => void) | undefined;
}): React.JSX.Element {
  const generated = useId();
  const id = textareaId ?? generated;
  const [body, setBody] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const disabled = body.trim() === "" || pending;

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${String(Math.min(el.scrollHeight, MAX_AUTO_HEIGHT))}px`;
  }, [body]);

  function send(): void {
    if (disabled) return;
    onSubmit(body.trim());
    setBody("");
  }

  function handleKeyDown(
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    } else if (onCancel !== undefined && event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  }

  const sharedProps: SharedComposerFormProps = {
    textareaRef: ref,
    id,
    label,
    placeholder,
    submitLabel,
    body,
    disabled,
    onBodyChange: setBody,
    onKeyDown: handleKeyDown,
    onSubmit: send,
    onCancel,
  };

  if (compact) return <CompactComposer {...sharedProps} />;
  if (hideLabel) return <CardComposer {...sharedProps} />;

  return (
    <form
      className="ar-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Field label={label} id={id}>
        {(control) => (
          <Textarea
            {...control}
            ref={ref}
            rows={2}
            placeholder={placeholder}
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
            }}
            onKeyDown={handleKeyDown}
          />
        )}
      </Field>
      <div className="ar-composer-actions">
        <span className="ar-composer-hint" aria-hidden="true">
          ⌘↵
        </span>
        {onCancel === undefined ? null : (
          <Button onClick={onCancel}>Cancel</Button>
        )}
        <Button type="submit" variant="primary" disabled={disabled}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
