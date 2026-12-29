import {
  Banner,
  Button,
  Dialog,
  DialogClose,
} from "@shepherdjerred/console-ui";
import { useState } from "react";

import { SelectField } from "#modules/llm/workbench/select-field.tsx";

const GRACE = [
  { value: "0", label: "Stops at once" },
  { value: "3600", label: "Works for 1 more hour" },
  { value: "86400", label: "Works for 1 more day" },
  { value: "604800", label: "Works for 7 more days" },
] as const;
const DEFAULT_GRACE = "86400";

/** A new secret for the same key, with time to move callers to it. */
export function RotateKey({
  name,
  overlapping,
  pending,
  failure,
  onOpen,
  onRotate,
}: {
  readonly name: string;
  /** The secret before the current one still works. */
  readonly overlapping: boolean;
  readonly pending: boolean;
  readonly failure: Error | null;
  readonly onOpen: () => void;
  /** Resolves to whether the gateway rotated the key. */
  readonly onRotate: (graceSeconds: number) => Promise<boolean>;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [grace, setGrace] = useState<string>(DEFAULT_GRACE);
  async function rotate(): Promise<void> {
    if (await onRotate(Number(grace))) setOpen(false);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen();
      }}
      size="sm"
      trigger={<Button>Rotate</Button>}
      title={`Rotate ${name}?`}
      description="The key gets a new secret, which is shown once. Its limits, budgets and spend stay."
      actions={
        <>
          <DialogClose render={<Button>Cancel</Button>} />
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => {
              void rotate();
            }}
          >
            {pending ? "Rotating…" : "Rotate key"}
          </Button>
        </>
      }
    >
      {overlapping ? (
        <Banner severity="warning">
          An older secret still has time left. It stops now, whatever you choose
          here.
        </Banner>
      ) : null}
      <SelectField
        label="The current secret"
        value={grace}
        options={GRACE}
        onChange={setGrace}
      />
      {failure === null ? null : (
        <Banner severity="error" role="alert">
          {failure.message}
        </Banner>
      )}
    </Dialog>
  );
}
