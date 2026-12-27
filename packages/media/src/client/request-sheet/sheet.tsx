import { useState, type ReactNode } from "react";
import type { MediaUser } from "#shared/contract.ts";
import {
  CommandError,
  commandNeedsReview,
} from "#client/target-controls/errors.tsx";
import {
  Sheet,
  SheetActions,
  SheetBody,
  closeSheet,
} from "#client/ui/sheet.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { DownloadsNote } from "./downloads-note.tsx";
import { LanguagePicker, Note, Problem, Report } from "./controls.tsx";
import styles from "./controls.module.css";
import { Episodes, ForWhom, Keeping, Seasons } from "./fields.tsx";
import { VariantPicker } from "#client/title/variant-picker.tsx";
import {
  initialValues,
  validationMessage,
  type SheetSubject,
  type SheetValues,
} from "./form.ts";
import { useTelevisionRequest, type RequestOutcome } from "./submit.ts";

const cx = classNames(styles);

type Props = {
  user: MediaUser;
  subject: SheetSubject;
  /** The sheet closed: stop rendering it. */
  onClose: () => void;
  /** The request was accepted, for this library item. */
  onRequested?: (outcome: { mediaId: string }) => void;
};

type FormProps = {
  user: MediaUser;
  subject: SheetSubject;
  onRequested: (outcome: { mediaId: string }) => void;
};

/** The sheet once the request is in: what happened, in the button's own word. */
function Requested({
  subject,
  outcome,
}: {
  subject: SheetSubject;
  outcome: RequestOutcome;
}) {
  return (
    <>
      <SheetBody>
        <p role="status">
          Requested. Media will let you know when {subject.title} is ready to
          watch.
        </p>
        {outcome.note !== null && <Note>{outcome.note}</Note>}
      </SheetBody>
      <SheetActions>
        <button
          className="button primary"
          type="button"
          // The button that sent the request is gone; focus moves here.
          ref={(button) => {
            button?.focus();
          }}
          onClick={(event) => {
            closeSheet(event.currentTarget);
          }}
        >
          Done
        </button>
      </SheetActions>
    </>
  );
}

/** Brings what stopped the request into view; the body may have scrolled. */
function reveal(problems: HTMLDivElement | null) {
  problems?.scrollIntoView({ block: "nearest" });
}

/** The form's own frame: its fields, what is wrong, and the two buttons. */
function RequestForm({
  user,
  problem,
  report = null,
  error,
  pending,
  blocked,
  onSubmit,
  onReview,
  children,
}: {
  user: MediaUser;
  /** Why the sheet cannot be sent as it stands. */
  problem: string | null;
  /** What a request that stopped part-way has and has not done. */
  report?: string | null;
  error: Error | null;
  pending: boolean;
  /** Something the sheet needs has not loaded. */
  blocked: boolean;
  onSubmit: () => void;
  onReview: () => void;
  children: ReactNode;
}) {
  const [attempted, setAttempted] = useState(false);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (problem === null) onSubmit();
      }}
    >
      <SheetBody>
        <DownloadsNote />
        {children}
        {user.restricted && (
          <Problem>
            Requests are paused for your account. Ask the library owner.
          </Problem>
        )}
        {((attempted && problem !== null) ||
          error !== null ||
          report !== null) && (
          // Keyed by what is wrong, so a new problem is revealed again.
          <div
            className={cx("outcome")}
            key={`${problem ?? ""}:${error?.message ?? ""}:${report ?? ""}`}
            ref={reveal}
          >
            {report !== null && <Report>{report}</Report>}
            {attempted && problem !== null && <Problem>{problem}</Problem>}
            <CommandError error={error} review={onReview} />
          </div>
        )}
      </SheetBody>
      <SheetActions>
        <button
          className="button"
          type="button"
          onClick={(event) => {
            closeSheet(event.currentTarget);
          }}
        >
          Cancel
        </button>
        <button
          className="button primary"
          type="submit"
          disabled={
            pending || blocked || user.restricted || commandNeedsReview(error)
          }
        >
          {pending ? "Requesting…" : "Request"}
        </button>
      </SheetActions>
    </form>
  );
}

function useSheetValues(subject: SheetSubject, user: MediaUser) {
  const [values, setValues] = useState(() => initialValues(subject, user));
  return {
    values,
    change: (patch: Partial<SheetValues>) => {
      setValues((current) => ({ ...current, ...patch }));
    },
  };
}

function TitleRequest({ user, subject, onRequested }: FormProps) {
  const { values, change } = useSheetValues(subject, user);
  const { request, locked, partial, review } = useTelevisionRequest(
    user,
    subject,
  );
  if (request.data !== undefined) {
    return <Requested subject={subject} outcome={request.data} />;
  }
  // The sheet's first control takes focus: who it is for, for the owner.
  const member = user.role !== "owner";
  const choosesSeasons =
    subject.kind === "series" && subject.seasons.length > 0;
  return (
    <RequestForm
      user={user}
      problem={validationMessage(subject, values)}
      report={partial}
      error={request.error}
      pending={request.isPending}
      blocked={false}
      onSubmit={() => {
        request.mutate(values, { onSuccess: onRequested });
      }}
      onReview={review}
    >
      <ForWhom
        user={user}
        value={values.requesterUserId}
        disabled={locked}
        onChange={(requesterUserId) => {
          change({ requesterUserId });
        }}
      />
      {subject.kind === "series" && (
        <Seasons
          subject={subject}
          values={values}
          disabled={locked}
          autoFocus={member}
          change={change}
        />
      )}
      <Keeping
        user={user}
        value={values.keeping}
        disabled={locked}
        onChange={(keeping) => {
          change({ keeping });
        }}
      />
      <LanguagePicker
        value={values.languages}
        disabled={locked}
        autoFocus={member && !choosesSeasons}
        onChange={(languages) => {
          change({ languages });
        }}
      />
      <VariantPicker
        kind={subject.kind === "movie" ? "movie" : "series"}
        tmdbId={
          "externalId" in subject.target
            ? subject.target.externalId
            : (subject.catalog?.externalId ?? null)
        }
        title={subject.title}
        year={subject.year}
        variant={values.variant}
        plexEditionLabel={values.plexEditionLabel}
        disabled={locked}
        onVariantChange={(variant) => {
          change({ variant });
        }}
        onPlexEditionLabelChange={(plexEditionLabel) => {
          change({ plexEditionLabel });
        }}
      />
      {subject.kind === "series" && values.scope === "series" && (
        <Episodes values={values} disabled={locked} change={change} />
      )}
    </RequestForm>
  );
}

/**
 * The one place a title is asked for: who it is for, which seasons, how long
 * to keep it, and the subtitle languages.
 *
 * It is open for as long as it is rendered:
 *
 *     {asking && (
 *       <RequestSheet
 *         user={user}
 *         subject={{ kind: "movie", title, target: { externalId } }}
 *         onClose={() => setAsking(false)}
 *       />
 *     )}
 *
 * It sends through the same commands, with the same retry keys, as every
 * other write: a title the household does not have yet joins the library
 * first.
 */
export function RequestSheet({ user, subject, onClose, onRequested }: Props) {
  const requested = (outcome: { mediaId: string }) => {
    onRequested?.(outcome);
  };
  return (
    <Sheet title={`Request ${subject.title}`} onClose={onClose}>
      <TitleRequest user={user} subject={subject} onRequested={requested} />
    </Sheet>
  );
}
