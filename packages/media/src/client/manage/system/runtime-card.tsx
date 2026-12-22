import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { z } from "zod";
import { RuntimeStateSchema } from "#shared/runtime/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { dateLabel } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge, Callout } from "#client/ui/feedback.tsx";
import { TextField } from "#client/ui/forms/field.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

type RuntimeState = z.infer<typeof RuntimeStateSchema>;

/** Controls the shared automation runtime (`Active` / `Paused`) via `/api/v1/admin/runtime`. */
export function RuntimeCard({ runtime }: { runtime: RuntimeState }) {
  const user = useUser();
  const [reason, setReason] = useState(runtime.reason ?? "");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const nextMode = runtime.mode === "active" ? "paused" : "active";

  const toggle = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: "/admin/runtime",
        body: {
          mode: nextMode,
          expectedVersion: runtime.version,
          reason: reason.trim() === "" ? null : reason.trim(),
        },
        schema: RuntimeStateSchema,
      }),
    onSuccess: async (updated) => {
      setReason(updated.reason ?? "");
      setSavedNotice(
        updated.mode === "active"
          ? "Automation is now active."
          : "Automation is now paused.",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["manage-system"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-runtime"] }),
      ]);
    },
  });

  return (
    <Panel
      title="Automation runtime"
      description="Pause or resume background downloads, library reconciliation, and subtitle automation across the shared library."
    >
      <div className={cx("statusRow")}>
        <Badge tone={runtime.mode === "active" ? "ok" : "warn"}>
          {runtime.mode === "active" ? "Active" : "Paused"}
        </Badge>
        <p className={cx("meta")}>
          Updated {dateLabel(runtime.updatedAt)} · version{" "}
          {String(runtime.version)}
        </p>
      </div>
      {runtime.reason !== null && runtime.reason !== "" && (
        <p className={cx("meta")}>Current note: {runtime.reason}</p>
      )}
      <div className={cx("controls")}>
        <TextField
          label="Reason (optional)"
          name="runtime-reason"
          optional
          maxLength={500}
          value={reason}
          placeholder={
            runtime.mode === "active"
              ? "e.g. Disk maintenance"
              : "e.g. Maintenance complete"
          }
          onChange={(event) => {
            setReason(event.target.value);
            setSavedNotice(null);
          }}
          width="full"
        />
        <div className={cx("actionRow")}>
          <Button
            variant={runtime.mode === "active" ? "danger" : "primary"}
            busy={toggle.isPending}
            onClick={() => {
              setSavedNotice(null);
              toggle.mutate();
            }}
          >
            {runtime.mode === "active"
              ? "Pause automation"
              : "Activate automation"}
          </Button>
        </div>
      </div>
      {savedNotice !== null && <Callout tone="ok">{savedNotice}</Callout>}
      {toggle.error !== null && (
        <Callout tone="danger">
          Runtime mode did not change. {toggle.error.message}
        </Callout>
      )}
    </Panel>
  );
}
