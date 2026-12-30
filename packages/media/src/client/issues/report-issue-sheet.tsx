import { useId, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FlagIcon } from "lucide-react";
import type { IssueCategory } from "#domain/issues/state-machine.ts";
import type { MediaUser } from "#shared/contract.ts";
import { queryClient } from "#client/api.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout } from "#client/ui/feedback.tsx";
import { Sheet, SheetActions, SheetBody } from "#client/ui/sheet.tsx";
import {
  reportIssue,
  supportHistoryKey,
  type ReportConfirmation,
} from "./issue-api.ts";
import {
  CategoryFieldset,
  SeriesScopeFields,
  SubmittedConfirmation,
  type ReportIssueTarget,
} from "./report-issue-fields.tsx";
import styles from "./issues.module.css";

const cx = classNames(styles);

function parseOptionalNonNegativeInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !/^\d+$/u.test(trimmed)) return undefined;
  return Number.parseInt(trimmed, 10);
}

function validateDescription(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length < 5) {
    return "Describe what went wrong in at least 5 characters so it can be investigated.";
  }
  if (trimmed.length > 4000) {
    return "Keep the description under 4,000 characters.";
  }
  return null;
}

function resolveReportScope(
  target: ReportIssueTarget,
  seasonText: string,
  episodeText: string,
) {
  const isSeries = target.kind === "series";
  return {
    seasonNumber: isSeries
      ? parseOptionalNonNegativeInt(seasonText)
      : (target.seasonNumber ?? undefined),
    episodeNumber: isSeries
      ? parseOptionalNonNegativeInt(episodeText)
      : (target.episodeNumber ?? undefined),
  };
}

export function ReportIssueForm({
  user,
  target,
  onCancel,
}: {
  user: MediaUser;
  target: ReportIssueTarget;
  onCancel?: () => void;
}) {
  const formId = useId();
  const categoryName = useId();
  const descriptionId = useId();
  const descriptionHelpId = useId();
  const descriptionErrorId = useId();
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);

  const [category, setCategory] = useState<IssueCategory>("quality");
  const [description, setDescription] = useState("");
  const [touched, setTouched] = useState(false);
  const [seasonText, setSeasonText] = useState(
    target.seasonNumber == null ? "" : String(target.seasonNumber),
  );
  const [episodeText, setEpisodeText] = useState(
    target.episodeNumber == null ? "" : String(target.episodeNumber),
  );
  const [created, setCreated] = useState<ReportConfirmation | null>(null);
  const descriptionError = touched ? validateDescription(description) : null;

  const mutation = useMutation({
    mutationFn: () => {
      const { seasonNumber, episodeNumber } = resolveReportScope(
        target,
        seasonText,
        episodeText,
      );
      return reportIssue(
        {
          actorId: user.id,
          mediaId: target.mediaId,
          body: {
            category,
            description: description.trim(),
            ...(seasonNumber === undefined ? {} : { seasonNumber }),
            ...(episodeNumber === undefined ? {} : { episodeNumber }),
          },
        },
        user.issueWriter,
      );
    },
    onSuccess: async (confirmation) => {
      setCreated(confirmation);
      await queryClient.invalidateQueries({
        queryKey:
          confirmation.kind === "support"
            ? supportHistoryKey(user.id)
            : ["issues"],
      });
    },
  });

  if (created !== null) {
    return (
      <SubmittedConfirmation
        user={user}
        created={created}
        {...(onCancel === undefined ? {} : { onDone: onCancel })}
      />
    );
  }

  return (
    <form
      id={formId}
      className={cx("form")}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (validateDescription(description) !== null) {
          descriptionRef.current?.focus();
          return;
        }
        mutation.mutate();
      }}
    >
      <SheetBody>
        <div className={cx("container")}>
          <CategoryFieldset
            categoryName={categoryName}
            category={category}
            onChange={setCategory}
          />
          <SeriesScopeFields
            target={target}
            seasonText={seasonText}
            episodeText={episodeText}
            onSeasonChange={setSeasonText}
            onEpisodeChange={setEpisodeText}
          />
          <div className={cx("field")}>
            <label className={cx("label")} htmlFor={descriptionId}>
              Details <span aria-hidden="true">*</span>
            </label>
            <p className={cx("hint")} id={descriptionHelpId}>
              Include timestamps, subtitle language, or playback symptoms if you
              have them.{" "}
              {user.issueWriter === "support"
                ? "The title and episode context are included."
                : "Current file and transfer diagnostics are attached automatically."}
            </p>
            <textarea
              ref={descriptionRef}
              id={descriptionId}
              name="description"
              className={cx("textarea")}
              rows={4}
              required
              minLength={5}
              maxLength={4000}
              value={description}
              aria-invalid={descriptionError === null ? undefined : "true"}
              aria-describedby={
                descriptionError === null
                  ? descriptionHelpId
                  : `${descriptionHelpId} ${descriptionErrorId}`
              }
              onBlur={() => {
                setTouched(true);
              }}
              onChange={(event) => {
                setDescription(event.target.value);
              }}
            />
            {descriptionError !== null && (
              <p
                className={cx("fieldError")}
                id={descriptionErrorId}
                role="alert"
              >
                {descriptionError}
              </p>
            )}
          </div>
          {mutation.error !== null && (
            <Callout tone="danger">{mutation.error.message}</Callout>
          )}
        </div>
      </SheetBody>
      <SheetActions>
        {onCancel !== undefined && (
          <Button variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          busy={mutation.isPending}
          disabled={mutation.isPending}
        >
          {mutation.isPending ? "Submitting…" : "Submit report"}
        </Button>
      </SheetActions>
    </form>
  );
}

/** Member & owner trigger button that opens the Report an Issue sheet. */
export function ReportIssueButton({
  user,
  target,
  label = "Report an issue",
  disabled = false,
}: {
  user: MediaUser;
  target: ReportIssueTarget;
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="quiet"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
        }}
      >
        <FlagIcon aria-hidden="true" size={16} />
        {label}
      </Button>
      {open && (
        <Sheet
          title={`Report an issue — ${target.title}`}
          onClose={() => {
            setOpen(false);
          }}
        >
          <ReportIssueForm
            user={user}
            target={target}
            onCancel={() => {
              setOpen(false);
            }}
          />
        </Sheet>
      )}
    </>
  );
}
