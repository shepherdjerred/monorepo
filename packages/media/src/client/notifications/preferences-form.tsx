import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CommandResultSchema } from "#shared/api.ts";
import type { NotificationPreferences } from "#shared/notifications/preferences.ts";
import type { MediaUser } from "#shared/contract.ts";
import { writeApi } from "#client/api.ts";
import { classNames } from "#client/ui/class-names.ts";
import styles from "./notifications.module.css";

const cx = classNames(styles);

type Draft = Pick<
  NotificationPreferences,
  | "inAppEnabled"
  | "emailEnabled"
  | "discordEnabled"
  | "subtitlesReady"
  | "issues"
  | "requestStalled"
  | "upgrades"
  | "removalCompleted"
  | "newRequests"
>;

function Check({
  label,
  hint = null,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string | null;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const hintId = useId();
  return (
    <div className={cx("check")}>
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint === null ? undefined : hintId}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        {label}
      </label>
      {hint !== null && (
        <p className={cx("checkHint")} id={hintId}>
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * Which channels Media uses and which event categories it sends. Saved as one
 * change that names the version it was read at.
 */
export function PreferencesForm({
  user,
  preferences,
  saved,
  onSaved,
  onRefresh,
}: {
  user: MediaUser;
  preferences: NotificationPreferences;
  saved: boolean;
  onSaved: (saved: boolean) => void;
  onRefresh: () => Promise<void>;
}) {
  const [draft, setDraftOnly] = useState<Draft>({
    inAppEnabled: preferences.inAppEnabled,
    emailEnabled: preferences.emailEnabled,
    discordEnabled: preferences.discordEnabled,
    subtitlesReady: preferences.subtitlesReady,
    issues: preferences.issues,
    requestStalled: preferences.requestStalled,
    upgrades: preferences.upgrades,
    removalCompleted: preferences.removalCompleted,
    newRequests: preferences.newRequests,
  });
  const save = useMutation({
    mutationFn: async () =>
      writeApi({
        actorId: user.id,
        path: "/notifications/preferences",
        method: "PUT",
        body: { ...draft, expectedVersion: preferences.version },
        schema: CommandResultSchema,
      }),
    onSuccess: async () => {
      onSaved(true);
      await onRefresh();
    },
  });
  function setDraft(next: Draft) {
    onSaved(false);
    setDraftOnly(next);
  }
  const discordHint = preferences.discordAvailable
    ? preferences.discordLinked
      ? null
      : "Link Discord first."
    : "Discord messages are not set up here.";
  const isOwner = user.role === "owner";
  return (
    <form
      className={cx("preferences")}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <fieldset className={cx("checks")}>
        <legend>Send notifications by</legend>
        <Check
          label="In-app notifications"
          hint="Show updates in the top-bar notification bell."
          checked={draft.inAppEnabled}
          onChange={(inAppEnabled) => {
            setDraft({ ...draft, inAppEnabled });
          }}
        />
        <Check
          label="Email"
          hint={preferences.emailVerified ? null : "Confirm an address first."}
          checked={draft.emailEnabled}
          disabled={!preferences.emailVerified}
          onChange={(emailEnabled) => {
            setDraft({ ...draft, emailEnabled });
          }}
        />
        <Check
          label="Discord direct message"
          hint={discordHint}
          checked={draft.discordEnabled}
          disabled={discordHint !== null}
          onChange={(discordEnabled) => {
            setDraft({ ...draft, discordEnabled });
          }}
        />
      </fieldset>
      <fieldset className={cx("checks")}>
        <legend>Tell me about</legend>
        <Check
          label="Subtitles ready"
          hint="Batched per season when requested subtitles finish installing."
          checked={draft.subtitlesReady}
          onChange={(subtitlesReady) => {
            setDraft({ ...draft, subtitlesReady });
          }}
        />
        <Check
          label="Issue updates"
          hint={
            isOwner
              ? "When library members report playback or media issues."
              : "When the owner updates or resolves an issue you reported."
          }
          checked={draft.issues}
          onChange={(issues) => {
            setDraft({ ...draft, issues });
          }}
        />
        <Check
          label="Stalled requests"
          hint="When a download stalls and needs attention or another release."
          checked={draft.requestStalled}
          onChange={(requestStalled) => {
            setDraft({ ...draft, requestStalled });
          }}
        />
        <Check
          label="A better version of something arrives"
          checked={draft.upgrades}
          onChange={(upgrades) => {
            setDraft({ ...draft, upgrades });
          }}
        />
        <Check
          label="A removal completes"
          checked={draft.removalCompleted}
          onChange={(removalCompleted) => {
            setDraft({ ...draft, removalCompleted });
          }}
        />
        {isOwner && (
          <Check
            label="New member requests"
            hint="Opt in to be notified when library members submit new requests."
            checked={draft.newRequests}
            onChange={(newRequests) => {
              setDraft({ ...draft, newRequests });
            }}
          />
        )}
      </fieldset>
      <div className={cx("formActions")}>
        <button
          className="button primary"
          type="submit"
          disabled={save.isPending}
        >
          {save.isPending ? "Saving…" : "Save preferences"}
        </button>
        {saved && (
          <p className={cx("formDone")} role="status">
            Preferences saved.
          </p>
        )}
      </div>
      {save.error !== null && (
        <p className={cx("formError")} role="alert">
          {save.error.message}
        </p>
      )}
    </form>
  );
}
