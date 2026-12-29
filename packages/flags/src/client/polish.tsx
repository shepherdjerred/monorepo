import { Fragment, type ReactNode } from "react";
import {
  Button,
  CopyButton,
  Dialog,
  DialogClose,
  toast,
  type PickerOptions,
} from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagsExceptionMetadata } from "@shepherdjerred/feature-flags/flags-wire.ts";
import { TerminalIcon } from "lucide-react";
import {
  EXCEPTION_STATUS_LABEL,
  EXCEPTION_STATUS_ORDER,
  isActionableException,
  trackerIssueUrl,
  type DeploymentStatusFilter,
} from "./views/review-model.ts";

type CliCommand = {
  readonly label: string;
  readonly command: string;
};

type IssueTextSegment =
  | {
      readonly kind: "text";
      readonly offset: number;
      readonly value: string;
    }
  | {
      readonly kind: "issue";
      readonly offset: number;
      readonly key: string;
      readonly href: string;
    };

const ISSUE_REF_PATTERN = /\b((?:AI|SJ)-\d+)\b/gu;

/** The `toolkit flags get` CLI command for a single flag in a deployment. */
function flagGetCommand(deploymentId: string, key: string): string {
  return `toolkit flags get ${deploymentId} ${key} --json`;
}

/** Copies text to the clipboard and shows a toast confirmation. */
async function copyToClipboard(label: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.notify(`Copied ${label}`, { description: text });
  } catch {
    toast.error(`Failed to copy ${label}`);
  }
}

/**
 * Splits prose from `managed-flag-inventory.json` into plain text and
 * canonical Tracker issue links (`AI-*` / `SJ-*`).
 */
function splitIssueRefs(text: string): IssueTextSegment[] {
  const segments: IssueTextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(ISSUE_REF_PATTERN)) {
    const key = match[1];
    const start = match.index;
    if (key === undefined) continue;
    if (start > cursor) {
      segments.push({
        kind: "text",
        offset: cursor,
        value: text.slice(cursor, start),
      });
    }
    segments.push({
      kind: "issue",
      offset: start,
      key,
      href: trackerIssueUrl(key),
    });
    cursor = start + key.length;
  }
  if (cursor < text.length) {
    segments.push({
      kind: "text",
      offset: cursor,
      value: text.slice(cursor),
    });
  }
  return segments;
}

/** Renders inventory prose with clickable Tracker links for `AI-*` / `SJ-*` keys. */
function IssueLinkedText({
  text,
}: {
  readonly text: string;
}): React.JSX.Element {
  return (
    <>
      {splitIssueRefs(text).map((segment) =>
        segment.kind === "text" ? (
          <Fragment key={`t:${String(segment.offset)}`}>
            {segment.value}
          </Fragment>
        ) : (
          <a
            key={`i:${segment.key}:${String(segment.offset)}`}
            className="ui-mono fl-issue-link"
            href={segment.href}
            target="_blank"
            rel="noreferrer"
          >
            {segment.key}
          </a>
        ),
      )}
    </>
  );
}

/** Compact strip of copyable `toolkit flags` CLI commands for drift and review views. */
function CliCommandStrip({
  label,
  commands,
  note,
}: {
  readonly label: string;
  readonly commands: readonly CliCommand[];
  readonly note?: string | undefined;
}): React.JSX.Element {
  return (
    <div className="fl-cli-strip fl-pad" role="region" aria-label={label}>
      <div className="fl-cli-list">
        {commands.map((item) => (
          <div key={item.command} className="fl-cli-item">
            <TerminalIcon className="fl-icon" aria-hidden="true" />
            <span className="ui-muted fl-cli-label">{item.label}</span>
            <code className="ui-mono fl-cli-cmd">{item.command}</code>
            <CopyButton
              text={item.command}
              label={`Copy ${item.label.toLowerCase()} command`}
            />
          </div>
        ))}
      </div>
      {note === undefined ? null : (
        <p className="ui-muted fl-cli fl-cli-note">{note}</p>
      )}
    </div>
  );
}

/** Lifecycle status picker options for a deployment page's flag list. */
function deploymentStatusOptions(
  flags: readonly FlagValue[],
  exceptions: ReadonlyMap<string, FlagsExceptionMetadata>,
  selected: DeploymentStatusFilter,
): PickerOptions {
  const matched = flags.flatMap((flag) => {
    const exception = exceptions.get(flag.key);
    return exception === undefined ? [] : [exception];
  });
  const actionable = matched.filter((exception) =>
    isActionableException(exception),
  ).length;
  const byStatus = EXCEPTION_STATUS_ORDER.flatMap((status) => {
    const count = matched.filter(
      (exception) => exception.status === status,
    ).length;
    return selected === status || count > 0
      ? [
          {
            value: status,
            label: EXCEPTION_STATUS_LABEL[status],
            detail: String(count),
          },
        ]
      : [];
  });
  return [
    { value: "all", label: "All flags", detail: String(flags.length) },
    {
      value: "with_exception",
      label: "With exception",
      detail: String(matched.length),
    },
    { value: "actionable", label: "Actionable", detail: String(actionable) },
    ...(byStatus.length === 0
      ? []
      : [{ label: "Lifecycle status", options: byStatus }]),
  ];
}

function SaveReviewDialog({
  open,
  onOpenChange,
  flagKey,
  revision,
  onConfirm,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly flagKey: string;
  readonly revision: number;
  readonly onConfirm: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={
        <>
          Save <span className="ui-mono">{flagKey}</span>
        </>
      }
      description={`The value stored at revision ${String(revision)} (before) against your draft (after).`}
      actions={
        <>
          <DialogClose render={<Button type="button">Cancel</Button>} />
          <Button type="button" variant="primary" onClick={onConfirm}>
            Save
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

export const FlagsPolish = {
  CliCommandStrip,
  IssueLinkedText,
  SaveReviewDialog,
  splitIssueRefs,
  flagGetCommand,
  copyToClipboard,
  deploymentStatusOptions,
} as const;
