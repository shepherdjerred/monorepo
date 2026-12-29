/**
 * Row ContextMenu for Findings tables: Open finding, Copy SEC-N, Copy CLI command,
 * with Shift+F10 / ContextMenu keyboard retargeting to `tr[data-current][data-key]`.
 */
import {
  ContextMenu,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  isContextMenuKey,
  toast,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { ArrowUpRightIcon, CopyIcon, TerminalIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { findingDetailPath, securityLinks } from "#client/paths.ts";

type FindingContextRow = {
  readonly id: string;
  readonly projectSlug: string;
  readonly identifier: string;
};

const CURRENT_ROW_SELECTOR = "tr[data-current][data-key]";

type KeyedNode =
  | Element
  | { readonly dataset: Readonly<Record<string, string | undefined>> }
  | null;

type KeyedHost = {
  readonly querySelector: (selector: string) => KeyedNode;
};

export function resolveContextMenuRowKey(
  clicked: KeyedNode,
  host: KeyedHost | null,
): string | null {
  const pick = (el: KeyedNode): string | null =>
    el !== null && "dataset" in el ? (el.dataset["key"] ?? null) : null;
  return (
    pick(clicked) ?? pick(host?.querySelector(CURRENT_ROW_SELECTOR) ?? null)
  );
}

async function copyFindingValue(payload: string, description: string) {
  const clipboard =
    typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (clipboard === undefined) {
    toast.error(`Clipboard unavailable for ${description}`);
    return;
  }
  await clipboard.writeText(payload).then(
    () => {
      toast.notify(`Copied ${description}`);
    },
    () => {
      toast.error(`Could not copy ${description}`);
    },
  );
}

function retargetKeyboardContextMenu(
  event: KeyboardEvent<HTMLElement>,
  container: Element | null,
): void {
  if (!isContextMenuKey(event)) return;
  const row = container?.querySelector(CURRENT_ROW_SELECTOR) ?? null;
  if (!(row instanceof HTMLElement)) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(16, rect.width / 2),
      clientY: rect.top + Math.min(rect.height, 28),
    }),
  );
}

export function FindingRowContextMenu({
  rows,
  children,
}: {
  readonly rows: readonly FindingContextRow[];
  readonly children: ReactNode;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRow =
    activeKey === null ? undefined : rows.find((row) => row.id === activeKey);
  const detailHref =
    activeRow === undefined
      ? undefined
      : findingDetailPath(activeRow.projectSlug, activeRow.identifier);

  return (
    <div
      ref={containerRef}
      onKeyDownCapture={(event) => {
        retargetKeyboardContextMenu(event, containerRef.current);
      }}
    >
      <ContextMenu
        label={
          activeRow === undefined
            ? "Finding actions"
            : `Actions for ${activeRow.identifier}`
        }
        targets="tr[data-key]"
        onOpenChange={(open, { target }) => {
          setActiveKey(
            open
              ? resolveContextMenuRowKey(target, containerRef.current)
              : null,
          );
        }}
        menu={
          activeRow === undefined || detailHref === undefined ? null : (
            <>
              <MenuLinkItem
                icon={ArrowUpRightIcon}
                href={detailHref}
                render={<RouterLink href={detailHref} />}
              >
                Open finding
              </MenuLinkItem>
              <MenuSeparator />
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  void copyFindingValue(
                    activeRow.identifier,
                    activeRow.identifier,
                  );
                }}
              >
                Copy {activeRow.identifier}
              </MenuItem>
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  void copyFindingValue(
                    securityLinks.findingCliCommand(activeRow.identifier),
                    `CLI command for ${activeRow.identifier}`,
                  );
                }}
              >
                Copy CLI command
              </MenuItem>
            </>
          )
        }
      >
        {children}
      </ContextMenu>
    </div>
  );
}
