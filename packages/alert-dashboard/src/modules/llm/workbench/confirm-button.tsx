import {
  Banner,
  Button,
  Dialog,
  DialogClose,
} from "@shepherdjerred/console-ui";
import { useState, type ReactNode } from "react";

/** A button whose action needs a second, explicit yes. */
export function ConfirmButton({
  label,
  icon,
  title,
  description,
  confirm,
  tone = "danger",
  onConfirm,
}: {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description: ReactNode;
  /** The confirming button, e.g. "Delete grant". */
  readonly confirm: string;
  /** `primary` for a change that restores something. */
  readonly tone?: "danger" | "primary";
  readonly onConfirm: () => Promise<unknown>;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (error_: unknown) {
      setError(error_ instanceof Error ? error_.message : "The change failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(null);
      }}
      size="sm"
      trigger={
        <Button variant={tone === "danger" ? "danger" : "default"}>
          {icon}
          {label}
        </Button>
      }
      title={title}
      description={description}
      actions={
        <>
          <DialogClose render={<Button>Cancel</Button>} />
          <Button
            variant={tone}
            disabled={pending}
            onClick={() => {
              void run();
            }}
          >
            {pending ? "Working…" : confirm}
          </Button>
        </>
      }
    >
      {error === null ? null : (
        <Banner severity="error" role="alert">
          {error}
        </Banner>
      )}
    </Dialog>
  );
}
