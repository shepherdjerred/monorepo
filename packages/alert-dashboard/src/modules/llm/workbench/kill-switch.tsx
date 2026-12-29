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

import {
  llmKeysQuery,
  llmKillSwitchesQuery,
  useUpsertKillSwitch,
} from "#modules/llm/api.ts";
import { formatInt, hasGlobalKillSwitch } from "#modules/llm/presentation.ts";

/**
 * Stops, or resumes, every API request, after a confirmation. The gateway does
 * not check switches for subscription traffic, so that keeps running.
 */
export function GlobalKillSwitch(): React.JSX.Element {
  const switches = useQuery(llmKillSwitchesQuery());
  const upsert = useUpsertKillSwitch();
  const [open, setOpen] = useState(false);
  // Only the dialog names the keys, and every page has this button.
  const keys = useQuery({ ...llmKeysQuery(), enabled: open });
  const [reason, setReason] = useState("");
  const stopped = hasGlobalKillSwitch(switches.data ?? []);
  const action = stopped ? "Resume all API traffic" : "Stop all API traffic";
  const enabled = keys.data?.filter((key) => key.enabled).length;
  const callers =
    enabled === undefined
      ? "every virtual key"
      : `all ${formatInt(enabled)} enabled virtual keys`;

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
          {stopped ? "Resume API traffic" : "Kill switch"}
        </Button>
      }
      title={`${action}?`}
      description={
        stopped
          ? `Requests from ${callers} reach their provider again, unless another switch or budget stops them.`
          : `The gateway refuses every API request, from ${callers}, until you resume it. Subscription harnesses such as Claude Code and Codex are not stopped.`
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
