import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  Field,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { PowerIcon } from "lucide-react";
import { useState } from "react";

import { llmKillSwitchesQuery, useUpsertKillSwitch } from "#modules/llm/api.ts";
import { hasGlobalKillSwitch } from "#modules/llm/presentation.ts";

/** Stops, or resumes, every request through the gateway, after a confirmation. */
export function GlobalKillSwitch(): React.JSX.Element {
  const switches = useQuery(llmKillSwitchesQuery());
  const upsert = useUpsertKillSwitch();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const stopped = hasGlobalKillSwitch(switches.data ?? []);
  const action = stopped ? "Resume all traffic" : "Stop all traffic";

  async function confirm(): Promise<void> {
    try {
      await upsert.mutateAsync({
        scope: "global",
        target: "all",
        reason:
          reason.trim() === ""
            ? `${stopped ? "Resumed" : "Stopped"} from Hub`
            : reason.trim(),
        active: !stopped,
      });
      setOpen(false);
      setReason("");
    } catch {
      // The dialog stays open and shows `upsert.error`.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) upsert.reset();
      }}
      size="sm"
      trigger={
        <Button
          variant={stopped ? "primary" : "danger"}
          disabled={switches.data === undefined}
        >
          <PowerIcon aria-hidden="true" />
          {stopped ? "Resume traffic" : "Kill switch"}
        </Button>
      }
      title={`${action}?`}
      description={
        stopped
          ? "Every caller can reach its provider through the gateway again."
          : "The gateway refuses every request from every key and harness until you resume it."
      }
      actions={
        <>
          <DialogClose render={<Button>Cancel</Button>} />
          <Button
            variant={stopped ? "primary" : "danger"}
            disabled={upsert.isPending}
            onClick={() => {
              void confirm();
            }}
          >
            {upsert.isPending ? "Saving…" : action}
          </Button>
        </>
      }
    >
      <Field label="Reason" hint="Stored with the switch.">
        {(control) => (
          <input
            {...control}
            value={reason}
            onChange={(event) => {
              setReason(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      {upsert.error === null ? null : (
        <Banner severity="error" role="alert">
          {upsert.error.message}
        </Banner>
      )}
    </Dialog>
  );
}
