import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";

/** What may be done to one player-in-a-channel. Missing means not allowed. */
export type SubscriptionChange<T> = {
  onEditFilters?: (subscription: T) => void;
  onMove?: (subscription: T) => void;
  onToggleMute?: (subscription: T) => void;
  onAddChannel?: (subscription: T) => void;
  onRemove?: (subscription: T) => void;
  mutePending: boolean;
  removePending: boolean;
};

export function ChangeMenu<T extends { isMuted: boolean }>(props: {
  /** What the row is about, for the button's spoken name. */
  subject: string;
  /** Asked before removing. */
  confirmRemove: string;
  subscription: T;
  change: SubscriptionChange<T>;
}) {
  const { subscription, change } = props;
  const { onEditFilters, onMove, onToggleMute, onAddChannel, onRemove } =
    change;
  if (
    onEditFilters === undefined &&
    onAddChannel === undefined &&
    onRemove === undefined
  ) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Change ${props.subject}`}
          className={chipVariants({ variant: "ghost" })}
        >
          Change
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onEditFilters === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onEditFilters(subscription);
            }}
          >
            Edit filters
          </DropdownMenuItem>
        )}
        {onMove === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onMove(subscription);
            }}
          >
            Move to another channel
          </DropdownMenuItem>
        )}
        {onToggleMute === undefined ? null : (
          <DropdownMenuItem
            disabled={change.mutePending}
            onSelect={() => {
              onToggleMute(subscription);
            }}
          >
            {subscription.isMuted ? "Unmute" : "Mute"}
          </DropdownMenuItem>
        )}
        {onAddChannel === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onAddChannel(subscription);
            }}
          >
            Add channel
          </DropdownMenuItem>
        )}
        {onRemove === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={change.removePending}
              className="text-scout-danger focus:text-scout-danger"
              onSelect={() => {
                if (globalThis.confirm(props.confirmRemove)) {
                  onRemove(subscription);
                }
              }}
            >
              Remove
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
