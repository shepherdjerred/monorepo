/**
 * Shared modal form dialog wrapper with submit pending state, error alert, and
 * standard Cancel / Submit footer actions.
 */
import {
  Button,
  Dialog,
  DialogClose,
  Field,
  Textarea,
} from "@shepherdjerred/console-ui";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { errorMessage, useNotesDraft } from "#client/ui.tsx";

export function FindingMarkdownFields({
  initial,
  onDraftRef,
}: {
  readonly initial?:
    | {
        readonly id: string;
        readonly description: string;
        readonly reproduction: string;
        readonly notes: string;
      }
    | undefined;
  readonly onDraftRef: (reset: () => void) => void;
}): React.JSX.Element {
  const draft = useNotesDraft(
    "finding",
    initial?.id ?? "new",
    initial?.notes ?? "",
  );
  onDraftRef(draft.reset);
  return (
    <>
      <Field label="Description (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="description"
            rows={4}
            defaultValue={initial?.description ?? ""}
            placeholder="Root cause, affected code path, and recommended fix."
          />
        )}
      </Field>
      <Field label="Reproduction guide (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="reproduction"
            rows={4}
            defaultValue={initial?.reproduction ?? ""}
            placeholder="Step-by-step reproduction commands or PoC."
          />
        )}
      </Field>
      <Field
        label="Notes (Markdown)"
        {...(draft.dirty
          ? { hint: "Draft saved locally until you submit." }
          : {})}
      >
        {(control) => (
          <Textarea
            {...control}
            name="notes"
            rows={3}
            value={draft.value}
            onChange={(event) => {
              draft.onChange(event.currentTarget.value);
            }}
            placeholder="Triage notes, remediation progress, or verification evidence."
          />
        )}
      </Field>
    </>
  );
}

export function useDialogActionSession(onOpenChange: (open: boolean) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef(0);

  const mountRef = useCallback((node: Element | null) => {
    if (node === null) return;
    sessionRef.current += 1;
    return () => {
      sessionRef.current += 1;
      setPending(false);
      setError(null);
    };
  }, []);

  const runAction = async <T,>(
    task: () => Promise<T>,
    onSuccess?: (result: T) => void,
  ) => {
    if (pending) return;
    const session = sessionRef.current;
    setPending(true);
    setError(null);
    try {
      const result = await task();
      if (sessionRef.current !== session) return;
      onOpenChange(false);
      onSuccess?.(result);
    } catch (error_: unknown) {
      if (sessionRef.current !== session) return;
      setError(errorMessage(error_));
    } finally {
      if (sessionRef.current === session) {
        setPending(false);
      }
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && pending) return;
    if (!next) setError(null);
    onOpenChange(next);
  };

  return { pending, error, mountRef, runAction, handleOpenChange };
}

export function ModalFormDialog<T = void>({
  open,
  onOpenChange,
  size,
  title,
  description,
  submitLabel,
  pendingLabel = "Saving…",
  onSubmitForm,
  onSuccess,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly size?: ComponentProps<typeof Dialog>["size"];
  readonly title: string;
  readonly description: string;
  readonly submitLabel: string;
  readonly pendingLabel?: string;
  readonly onSubmitForm: (form: FormData) => Promise<T>;
  readonly onSuccess?: (result: T) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const formId = useId();
  const { pending, error, mountRef, runAction, handleOpenChange } =
    useDialogActionSession(onOpenChange);

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      {...(size === undefined ? {} : { size })}
      title={title}
      description={description}
      actions={
        <>
          <DialogClose render={<Button type="button" disabled={pending} />}>
            Cancel
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={pending}
          >
            {pending ? pendingLabel : submitLabel}
          </Button>
        </>
      }
    >
      <form
        ref={mountRef}
        id={formId}
        className="sec-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const formEl = event.currentTarget;
          void runAction(() => onSubmitForm(new FormData(formEl)), onSuccess);
        }}
      >
        {children}
        {error === null ? null : (
          <p className="ui-field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
