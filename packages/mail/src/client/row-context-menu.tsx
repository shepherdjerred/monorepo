import { useState, type ReactNode } from "react";
import {
  ContextMenu,
  MenuItem,
  MenuSeparator,
  toast,
} from "@shepherdjerred/console-ui";
import type { AdminMessageSummary } from "@shepherdjerred/mail/shared/contract.ts";
import {
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  RotateCwIcon,
  TerminalIcon,
} from "lucide-react";

import { buildMailRetryCommand, buildMailShowCommand } from "./mail-cli.ts";

async function copyToClipboard(text: string, label: string): Promise<void> {
  if (typeof navigator === "undefined") {
    toast.error(`Clipboard unavailable for ${label}`);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.notify(`Copied ${label}`);
  } catch {
    toast.error(`Could not copy ${label}`);
  }
}

function rowKeyFromTarget(target: Element | null): string | null {
  return target instanceof HTMLElement ? (target.dataset["key"] ?? null) : null;
}

/**
 * Shared row `ContextMenu` for the Outbox `DataTable`. Binds to `tr[data-key]`
 * rendered by `DataTable` so one menu serves every row.
 */
export function OutboxRowContextMenu({
  rows,
  onOpenPreview,
  onOpenDetails,
  children,
}: {
  readonly rows: readonly AdminMessageSummary[];
  readonly onOpenPreview: (id: string) => void;
  readonly onOpenDetails: (id: string) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRow =
    activeKey === null ? undefined : rows.find((row) => row.id === activeKey);

  return (
    <ContextMenu
      label={
        activeRow === undefined
          ? "Message actions"
          : `Actions for ${activeRow.subject.length > 0 ? activeRow.subject : activeRow.id}`
      }
      targets="tr[data-key]"
      onOpenChange={(open, { target }) => {
        setActiveKey(open ? rowKeyFromTarget(target) : null);
      }}
      menu={
        activeRow === undefined ? null : (
          <>
            <MenuItem
              icon={EyeIcon}
              onSelect={() => {
                onOpenPreview(activeRow.id);
              }}
            >
              Open preview
            </MenuItem>
            <MenuItem
              icon={ExternalLinkIcon}
              onSelect={() => {
                onOpenDetails(activeRow.id);
              }}
            >
              Open full details
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              icon={CopyIcon}
              onSelect={() => {
                void copyToClipboard(activeRow.id, "message ID");
              }}
            >
              Copy message ID
            </MenuItem>
            <MenuItem
              icon={TerminalIcon}
              onSelect={() => {
                void copyToClipboard(
                  buildMailShowCommand(activeRow.id),
                  "toolkit mail show command",
                );
              }}
            >
              Copy toolkit mail show
            </MenuItem>
            <MenuItem
              icon={RotateCwIcon}
              onSelect={() => {
                void copyToClipboard(
                  buildMailRetryCommand(activeRow.id),
                  "toolkit mail retry command",
                );
              }}
            >
              Copy toolkit mail retry
            </MenuItem>
          </>
        )
      }
    >
      {children}
    </ContextMenu>
  );
}
