import {
  Chip,
  DataTable,
  ExactTime,
  IconButton,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessageSummary,
} from "@shepherdjerred/mail/shared/contract.ts";
import { EyeIcon } from "lucide-react";
import { useMemo } from "react";

import {
  formatRecipientsCompact,
  messageStatusLabel,
  messageStatusSeverity,
} from "./format.ts";
import { MailLink } from "./router-link.tsx";
import { OutboxRowContextMenu } from "./row-context-menu.tsx";

export function OutboxTable({
  items,
  onOpenPreview,
  onOpenDetails,
}: {
  readonly items: readonly AdminMessageSummary[];
  readonly onOpenPreview: (id: string) => void;
  readonly onOpenDetails: (id: string) => void;
}): React.JSX.Element {
  const columns = useMemo<readonly DataTableColumn<AdminMessageSummary>[]>(
    () => [
      {
        key: "status",
        header: "Status",
        render: (item) => (
          <StatusGlyph
            severity={messageStatusSeverity(item.status)}
            label={messageStatusLabel(item.status)}
          />
        ),
        sortValue: (item) => item.status,
        exportValue: (item) => item.status,
      },
      {
        key: "subject",
        header: "Subject",
        isRowHeader: true,
        fill: true,
        render: (item) => (
          <span className="mail-subject">
            <MailLink
              className="ui-truncate mail-subject-link"
              href={`/messages/${encodeURIComponent(item.id)}`}
            >
              {item.subject.length > 0 ? item.subject : "(no subject)"}
            </MailLink>
            {item.tag === null ? null : <Chip>{item.tag}</Chip>}
          </span>
        ),
        sortValue: (item) => item.subject,
        exportValue: (item) => item.subject,
      },
      {
        key: "sender",
        header: "Sender",
        render: (item) => formatMailClientLabel(item.clientId),
        sortValue: (item) => formatMailClientLabel(item.clientId),
        exportValue: (item) => formatMailClientLabel(item.clientId),
      },
      {
        key: "recipient",
        header: "Recipient",
        render: (item) => (
          <span
            className="ui-truncate ui-mono mail-recipient"
            title={item.recipients.join(", ")}
          >
            {formatRecipientsCompact(item.recipients)}
          </span>
        ),
        sortValue: (item) => item.recipients.join(", "),
        exportValue: (item) => item.recipients.join(", "),
      },
      {
        key: "attempts",
        header: "Attempts",
        align: "right",
        render: (item) => item.attemptCount,
        sortValue: (item) => item.attemptCount,
        exportValue: (item) => item.attemptCount,
      },
      {
        key: "updated",
        header: "Updated",
        render: (item) => (
          <span className="ui-muted">
            <ExactTime value={item.updatedAt} />
          </span>
        ),
        sortValue: (item) => item.updatedAt,
        exportValue: (item) => item.updatedAt,
      },
      {
        key: "preview",
        header: "Preview",
        align: "right",
        render: (item) => {
          const subject =
            item.subject.length > 0 ? item.subject : "(no subject)";
          return (
            <IconButton
              icon={EyeIcon}
              label={`Preview ${subject}`}
              onClick={() => {
                onOpenPreview(item.id);
              }}
            />
          );
        },
        exportValue: (item) => item.id,
      },
    ],
    [onOpenPreview],
  );

  return (
    <OutboxRowContextMenu
      rows={items}
      onOpenPreview={onOpenPreview}
      onOpenDetails={onOpenDetails}
    >
      <DataTable
        caption="Outbound mail messages"
        hideCaption
        rows={items}
        rowKey={(item) => item.id}
        rowLabel={(item) => (item.subject.length > 0 ? item.subject : item.id)}
        columns={columns}
        initialCap={Number.POSITIVE_INFINITY}
        keyboardNavigation
        onRowOpen={(item) => {
          onOpenPreview(item.id);
        }}
        exportFilename="mail-outbox"
        stack
      />
    </OutboxRowContextMenu>
  );
}
