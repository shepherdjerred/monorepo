/**
 * Shared modal form dialog wrapper with submit pending state, error alert, and
 * standard Cancel / Submit footer actions.
 */
import { Button, Dialog, DialogClose } from "@shepherdjerred/console-ui";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { errorMessage } from "#client/ui.tsx";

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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (formEl: HTMLFormElement) => {
    setPending(true);
    setError(null);
    try {
      const result = await onSubmitForm(new FormData(formEl));
      onOpenChange(false);
      onSuccess?.(result);
    } catch (error_: unknown) {
      setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      {...(size === undefined ? {} : { size })}
      title={title}
      description={description}
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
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
        id={formId}
        className="sec-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit(event.currentTarget);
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
