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

async function copyMailValue(
  value: string,
  description: string,
): Promise<void> {
  const clipboard =
    "clipboard" in globalThis.navigator ? globalThis.navigator.clipboard : null;
  if (clipboard === null) {
    toast.error(`Clipboard unavailable for ${description}`);
    return;
  }
  try {
    await clipboard.writeText(value);
  } catch {
    toast.error(`Could not copy ${description}`);
    return;
  }
  toast.notify(`Copied ${description}`);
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
                void copyMailValue(activeRow.id, "message ID");
              }}
            >
              Copy message ID
            </MenuItem>
            <MenuItem
              icon={TerminalIcon}
              onSelect={() => {
                void copyMailValue(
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
                void copyMailValue(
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
