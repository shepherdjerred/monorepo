import {
  CodeBlock,
  CopyButton,
  EmailPreview,
  State,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";
import type { AdminMessageDetail } from "@shepherdjerred/mail/shared/contract.ts";
import { useMemo, useState } from "react";

import { buildMailRetryCommand, buildMailShowCommand } from "./mail-cli.ts";

/**
 * Copyable `toolkit mail` CLI strip for a message: shows `toolkit mail retry`
 * for failed/retrying messages and `toolkit mail show` alongside it.
 */
export function MailCliStrip({
  id,
  canRetry,
}: {
  readonly id: string;
  readonly canRetry: boolean;
}): React.JSX.Element {
  const primaryCommand = canRetry
    ? buildMailRetryCommand(id)
    : buildMailShowCommand(id);
  const primaryLabel = canRetry ? "Copy retry command" : "Copy show command";

  return (
    <div className="mail-cli-strip" role="region" aria-label="Mail CLI command">
      <code className="ui-mono mail-cli-command">{primaryCommand}</code>
      <div className="mail-cli-actions">
        <CopyButton text={primaryCommand} label={primaryLabel} variant="text" />
        {canRetry ? (
          <CopyButton
            text={buildMailShowCommand(id)}
            label="Copy show command"
            variant="icon"
          />
        ) : null}
      </div>
    </div>
  );
}

type PreviewTab = "html" | "plain";

export function PreviewBody({
  detail,
  subjectText,
}: {
  readonly detail: AdminMessageDetail;
  readonly subjectText: string;
}): React.JSX.Element {
  const hasHtml = detail.htmlBody !== null && detail.htmlBody.length > 0;
  const hasPlain = detail.plainBody !== null && detail.plainBody.length > 0;
  const defaultTab: PreviewTab = hasHtml ? "html" : "plain";
  const [selectedTab, setSelectedTab] = useState<PreviewTab | undefined>(
    undefined,
  );
  const activeTab = selectedTab ?? defaultTab;

  const tabOptions: readonly TabOption<PreviewTab>[] = useMemo(
    () => [
      { value: "html", label: "HTML preview" },
      { value: "plain", label: "Plain text" },
    ],
    [],
  );

  if (!hasHtml && !hasPlain) {
    return (
      <State kind="empty">No preview body was stored for this message.</State>
    );
  }

  return (
    <>
      {hasHtml && hasPlain ? (
        <div className="ui-toolbar">
          <Tabs
            label="Preview body format"
            options={tabOptions}
            value={activeTab}
            onChange={setSelectedTab}
          />
        </div>
      ) : null}
      {activeTab === "html" && hasHtml ? (
        <EmailPreview
          html={detail.htmlBody ?? ""}
          title={`HTML email preview: ${subjectText}`}
        />
      ) : (
        <CodeBlock code={detail.plainBody ?? ""} label="Plain text body" wrap />
      )}
    </>
  );
}
