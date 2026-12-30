import { useId } from "react";
import { Link } from "react-router";
import {
  ISSUE_CATEGORIES,
  ISSUE_CATEGORY_INFO,
  type IssueCategory,
} from "#domain/issues/state-machine.ts";
import type { MediaKind, MediaUser } from "#shared/contract.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout } from "#client/ui/feedback.tsx";
import { SheetActions, SheetBody } from "#client/ui/sheet.tsx";
import type { ReportConfirmation } from "./issue-api.ts";
import styles from "./issues.module.css";

const cx = classNames(styles);

export type ReportIssueTarget = {
  mediaId: string;
  title: string;
  kind: MediaKind;
  seasonNumber?: number | null | undefined;
  episodeNumber?: number | null | undefined;
  seasons?: readonly { seasonNumber: number; title: string }[] | undefined;
};

export function SeriesScopeFields({
  target,
  seasonText,
  episodeText,
  onSeasonChange,
  onEpisodeChange,
}: {
  target: ReportIssueTarget;
  seasonText: string;
  episodeText: string;
  onSeasonChange: (value: string) => void;
  onEpisodeChange: (value: string) => void;
}) {
  const seasonId = useId();
  const episodeId = useId();
  if (target.kind !== "series") return null;
  const seasons = target.seasons ?? [];
  return (
    <div className={cx("fieldRow")}>
      <div className={cx("field")}>
        <label className={cx("label")} htmlFor={seasonId}>
          Season (optional)
        </label>
        {seasons.length > 0 ? (
          <select
            id={seasonId}
            name="seasonNumber"
            className={cx("select")}
            value={seasonText}
            onChange={(event) => {
              onSeasonChange(event.target.value);
            }}
          >
            <option value="">Whole series</option>
            {seasons.map((season) => (
              <option
                key={season.seasonNumber}
                value={String(season.seasonNumber)}
              >
                {season.title}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={seasonId}
            name="seasonNumber"
            type="text"
            inputMode="numeric"
            pattern="\d*"
            className={cx("input")}
            value={seasonText}
            onChange={(event) => {
              onSeasonChange(event.target.value);
            }}
            placeholder="e.g. 2"
          />
        )}
      </div>
      <div className={cx("field")}>
        <label className={cx("label")} htmlFor={episodeId}>
          Episode (optional)
        </label>
        <input
          id={episodeId}
          name="episodeNumber"
          type="text"
          inputMode="numeric"
          pattern="\d*"
          className={cx("input")}
          value={episodeText}
          onChange={(event) => {
            onEpisodeChange(event.target.value);
          }}
          placeholder="e.g. 4"
        />
      </div>
    </div>
  );
}

export function CategoryFieldset({
  categoryName,
  category,
  onChange,
}: {
  categoryName: string;
  category: IssueCategory;
  onChange: (value: IssueCategory) => void;
}) {
  return (
    <fieldset className={cx("fieldset")}>
      <legend className={cx("legend")}>What is the issue?</legend>
      <div className={cx("categoryGrid")}>
        {ISSUE_CATEGORIES.map((option) => {
          const info = ISSUE_CATEGORY_INFO[option];
          return (
            <label className={cx("categoryOption")} key={option}>
              <input
                className="sr-only"
                type="radio"
                name={categoryName}
                value={option}
                checked={category === option}
                onChange={() => {
                  onChange(option);
                }}
              />
              <span className={cx("categoryOptionTitle")}>{info.label}</span>
              <span className={cx("categoryOptionDesc")}>
                {info.description}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function SubmittedConfirmation({
  user,
  created,
  onDone,
}: {
  user: MediaUser;
  created: ReportConfirmation;
  onDone?: () => void;
}) {
  const ownerQueue = created.kind === "media" && user.role === "owner";
  const destination = ownerQueue ? "/manage/issues" : "/issues";
  return (
    <>
      <SheetBody>
        <Callout tone="ok" title="Issue reported">
          {created.kind === "support" ? (
            <p>
              Support case <strong>{created.id}</strong> was created.
            </p>
          ) : (
            <p>
              Thanks — your{" "}
              {ISSUE_CATEGORY_INFO[created.issue.category].label.toLowerCase()}{" "}
              report for <strong>{created.issue.mediaTitle}</strong> was saved
              with a diagnostic snapshot for investigation.
            </p>
          )}
          <p>
            <Link to={destination}>
              {ownerQueue
                ? "Open owner issues queue"
                : "View my reported issues"}
            </Link>
          </p>
        </Callout>
      </SheetBody>
      <SheetActions>
        {onDone !== undefined && (
          <Button variant="primary" onClick={onDone}>
            Done
          </Button>
        )}
      </SheetActions>
    </>
  );
}
