import { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { RecentSubmission } from "#domain/schemas.ts";
import { copyTextToClipboard } from "#shared/local-export.ts";

export function SubmissionSuccessCard(props: {
  readonly submission: RecentSubmission;
  readonly warning: string | null;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [copiedId, setCopiedId] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(props.submission.identifier);
    if (ok) setCopiedId(true);
  };

  return (
    <div className="bf-success-card">
      <div>
        Created Tracker issue{" "}
        <span className="bf-success-id">{props.submission.identifier}</span>
      </div>
      <div>{props.submission.title}</div>
      {props.warning !== null && (
        <div className="bf-alert" data-tone="warn">
          {props.warning}
        </div>
      )}
      <div className="bf-btn-row">
        <a
          className="bf-btn"
          data-variant="primary"
          href={props.submission.issueUrl}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={13} aria-hidden="true" />
          Open in Tracker
        </a>
        <button
          type="button"
          className="bf-btn"
          onClick={() => {
            void handleCopy();
          }}
        >
          {copiedId ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
          {copiedId ? "Copied" : "Copy ID"}
        </button>
        <button type="button" className="bf-btn" onClick={props.onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
