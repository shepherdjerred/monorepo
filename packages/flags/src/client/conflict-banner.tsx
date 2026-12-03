import { Banner, Button } from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { DiffView } from "./code.tsx";
import { reviewText } from "./model.ts";

export type ConflictBannerProps = {
  /** The revision another write landed at. */
  readonly revision: number;
  /** The flag as stored now; undefined when the other write removed it. */
  readonly theirs: FlagValue | undefined;
  readonly draft: FlagValue;
  readonly onLoadTheirs: () => void;
};

/** Warns that a save was not applied and diffs their flag against the draft. */
export function ConflictBanner({
  revision,
  theirs,
  draft,
  onLoadTheirs,
}: ConflictBannerProps): React.JSX.Element {
  return (
    <>
      <Banner
        severity="warning"
        label="Revision conflict"
        role="alert"
        actions={
          theirs === undefined ? undefined : (
            <Button type="button" onClick={onLoadTheirs}>
              Load their version
            </Button>
          )
        }
      >
        Another write landed at revision {revision}. This save was not applied.
        {theirs === undefined ? " This flag is gone from their document." : ""}
      </Banner>
      {theirs === undefined ? null : (
        <div className="fl-conflict-diff">
          <p className="ui-muted">
            Their flag (before) against your draft (after).
          </p>
          <DiffView
            original={reviewText(theirs)}
            modified={reviewText(draft)}
            labels={{ original: "Their flag", modified: "Your draft" }}
          />
        </div>
      )}
    </>
  );
}
