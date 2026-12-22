import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  StaleLibraryRulesViewSchema,
  UpdateStaleLibraryRulesSchema,
  type StaleLibraryRulesView,
} from "#shared/system/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { dateLabel } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { classNames } from "#client/ui/class-names.ts";
import { TextField } from "#client/ui/forms/field.tsx";
import { Form, FormFooter } from "#client/ui/forms/form.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

/**
 * Maintainerr-style stale-library age rules:
 * 1. Unwatched stale threshold (days since added with zero watches)
 * 2. Watched stale threshold (days since last watch before leaving-soon/quarantine)
 */
export function RetentionRulesCard({
  policy,
}: {
  policy: StaleLibraryRulesView;
}) {
  const user = useUser();
  const headingId = useId();
  const [unwatchedDays, setUnwatchedDays] = useState(
    String(policy.unwatchedStaleDays),
  );
  const [watchedDays, setWatchedDays] = useState(
    String(policy.watchedStaleDays),
  );
  const [saved, setSaved] = useState<string | null>(null);

  const dirty =
    unwatchedDays !== String(policy.unwatchedStaleDays) ||
    watchedDays !== String(policy.watchedStaleDays);

  const save = useMutation({
    mutationFn: () => {
      const parsed = UpdateStaleLibraryRulesSchema.parse({
        unwatchedStaleDays: Number(unwatchedDays),
        watchedStaleDays: Number(watchedDays),
      });
      return writeApi({
        actorId: user.id,
        path: "/manage/retention/policy",
        method: "PUT",
        body: parsed,
        schema: StaleLibraryRulesViewSchema,
      });
    },
    onSuccess: async (updated) => {
      setUnwatchedDays(String(updated.unwatchedStaleDays));
      setWatchedDays(String(updated.watchedStaleDays));
      setSaved(
        `Stale-library rules saved: ${String(updated.unwatchedStaleDays)} days unwatched, ${String(updated.watchedStaleDays)} days after last watch.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["manage-system"] });
    },
  });

  return (
    <Panel
      title="Stale-library age rules"
      description="Temporary library items age out after these thresholds, followed by a 7-day reminder window, 7 days in Leaving soon, and 7 days in recoverable quarantine. Pinned and Keep-for-good titles are never removed."
    >
      <Form
        labelledBy={headingId}
        dirty={dirty}
        validate={() => {
          const problems: Record<string, string> = {};
          const u = Number(unwatchedDays);
          const w = Number(watchedDays);
          if (!Number.isInteger(u) || u < 7 || u > 365) {
            problems["unwatchedStaleDays"] =
              "Enter a whole number between 7 and 365 days.";
          }
          if (!Number.isInteger(w) || w < 7 || w > 365) {
            problems["watchedStaleDays"] =
              "Enter a whole number between 7 and 365 days.";
          }
          return problems;
        }}
        onSubmit={() => {
          setSaved(null);
          save.mutate();
        }}
      >
        <h3 id={headingId} className="sr-only">
          Stale-library thresholds
        </h3>
        <div className={cx("ruleGrid")}>
          <TextField
            label="Unwatched stale threshold"
            description="Days after a title becomes available with zero watches before sending a reminder and moving to Leaving soon."
            name="unwatchedStaleDays"
            type="number"
            min={7}
            max={365}
            step={1}
            unit="days"
            required
            requiredMessage="Enter a threshold in days."
            value={unwatchedDays}
            onChange={(event) => {
              setUnwatchedDays(event.target.value);
              setSaved(null);
            }}
          />
          <TextField
            label="Watched stale threshold"
            description="Days since the last watch before a title moves to Leaving soon and recoverable quarantine."
            name="watchedStaleDays"
            type="number"
            min={7}
            max={365}
            step={1}
            unit="days"
            required
            requiredMessage="Enter a threshold in days."
            value={watchedDays}
            onChange={(event) => {
              setWatchedDays(event.target.value);
              setSaved(null);
            }}
          />
        </div>
        <p className={cx("meta")}>
          Leaving soon grace period: {String(policy.gracePeriodDays)} days ·
          Recoverable quarantine: {String(policy.quarantineDays)} days
          {policy.updatedAt !== null &&
            ` · Last updated ${dateLabel(policy.updatedAt)}`}
        </p>
        <FormFooter
          submitLabel="Save age rules"
          pendingLabel="Saving…"
          pending={save.isPending}
          saved={saved}
          error={save.error}
        />
      </Form>
    </Panel>
  );
}
