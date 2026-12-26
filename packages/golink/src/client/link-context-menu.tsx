import {
  CopyIcon,
  ExternalLinkIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import {
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
} from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";

type LinkRowHandlers = {
  readonly onEdit: (item: LinkItem) => void;
  readonly onOverride: (item: LinkItem) => void;
  readonly onDelete: (item: LinkItem) => void;
  readonly onCopyShortlink?: (item: LinkItem) => void;
  readonly onCopyDestination?: (item: LinkItem) => void;
};

export function LinkContextMenuItems({
  item,
  writesEnabled,
  deletingShort,
  onEdit,
  onOverride,
  onDelete,
  onCopyShortlink,
  onCopyDestination,
}: LinkRowHandlers & {
  readonly item: LinkItem;
  readonly writesEnabled: boolean;
  readonly deletingShort: string | null;
}) {
  return (
    <>
      <MenuLinkItem
        href={`/${encodeURIComponent(item.short)}`}
        icon={ExternalLinkIcon}
      >
        Open go/{item.short}
      </MenuLinkItem>
      <MenuLinkItem href={item.targetUrl} icon={ExternalLinkIcon}>
        Open destination
      </MenuLinkItem>
      <MenuSeparator />
      <MenuItem
        icon={CopyIcon}
        shortcut="y"
        onSelect={() => {
          onCopyShortlink?.(item);
        }}
      >
        Copy shortlink URL
      </MenuItem>
      <MenuItem
        icon={CopyIcon}
        onSelect={() => {
          onCopyDestination?.(item);
        }}
      >
        Copy destination URL
      </MenuItem>
      {writesEnabled ? (
        <>
          <MenuSeparator />
          {item.kind === "manual" ? (
            <>
              <MenuItem
                icon={PencilIcon}
                shortcut="e"
                onSelect={() => {
                  onEdit(item);
                }}
              >
                Edit
              </MenuItem>
              <MenuItem
                icon={Trash2Icon}
                danger
                disabled={deletingShort === item.short}
                onSelect={() => {
                  onDelete(item);
                }}
              >
                Delete
              </MenuItem>
            </>
          ) : (
            <MenuItem
              icon={PencilIcon}
              shortcut="e"
              onSelect={() => {
                onOverride(item);
              }}
            >
              Override with manual link
            </MenuItem>
          )}
        </>
      ) : null}
    </>
  );
}
