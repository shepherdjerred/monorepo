import { Banner, Button, ButtonLink } from "@shepherdjerred/console-ui";
import { useMutation } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";

import type { TrackerIssue } from "./contract.ts";
import {
  closeQuickCreateIssue,
  holdQuickCreateOpen,
  LateAnswerError,
  type QuickCreateDraft,
} from "./store.ts";

/** How recording the issue on the page that opened the dialog is going. */
type LinkProgress = {
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly error: Error | null;
};

/**
 * Records a created issue on the page that opened the dialog. Separate from
 * creation: the issue exists even when this fails, so only this is offered
 * again. Recording the same link twice changes nothing.
 */
export function useIssueLink(onCreated: QuickCreateDraft["onCreated"]) {
  const link = useMutation({
    mutationFn: (record: () => Promise<void>) =>
      holdQuickCreateOpen(record(), "there was no answer in time."),
  });
  return {
    link,
    linkIssue: (issue: TrackerIssue): void => {
      if (onCreated !== undefined) link.mutate(() => onCreated(issue));
    },
  };
}

function LinkNotice({
  identifier,
  contextLabel,
  link,
  onRetry,
}: {
  readonly identifier: string;
  readonly contextLabel: string;
  readonly link: LinkProgress;
  readonly onRetry: () => void;
}): React.JSX.Element | null {
  if (link.isPending) {
    return (
      <Banner severity="info" role="status">
        {`Linking ${identifier} to ${contextLabel}…`}
      </Banner>
    );
  }
  if (link.error !== null) {
    const outcome =
      link.error instanceof LateAnswerError
        ? "may not be linked"
        : "was not linked";
    return (
      <Banner
        severity="warning"
        role="alert"
        actions={
          <Button variant="primary" onClick={onRetry}>
            Try linking again
          </Button>
        }
      >
        {`${identifier} ${outcome} to ${contextLabel}: ${link.error.message}`}
      </Banner>
    );
  }
  return link.isSuccess ? (
    <Banner severity="ok" role="status">
      {`Linked ${identifier} to ${contextLabel}.`}
    </Banner>
  ) : null;
}

/** The dialog once the issue exists: only the link can still be tried again. */
export function CreatedIssue({
  issue,
  href,
  contextLabel = "this page",
  link,
  onRetryLink,
}: {
  readonly issue: TrackerIssue;
  readonly href: string;
  readonly contextLabel: string | undefined;
  readonly link: LinkProgress;
  readonly onRetryLink: () => void;
}): React.JSX.Element {
  return (
    <div className="trk-form">
      <Banner severity="ok" role="status">
        Created {issue.identifier}: {issue.title}
      </Banner>
      <LinkNotice
        identifier={issue.identifier}
        contextLabel={contextLabel}
        link={link}
        onRetry={onRetryLink}
      />
      <div className="trk-form-actions">
        <ButtonLink href={href}>
          Open in Tracker
          <ExternalLinkIcon aria-hidden="true" />
        </ButtonLink>
        <Button
          variant={link.error === null ? "primary" : "default"}
          disabled={link.isPending}
          onClick={() => {
            closeQuickCreateIssue();
          }}
        >
          {link.error === null ? "Done" : "Close without linking"}
        </Button>
      </div>
    </div>
  );
}
