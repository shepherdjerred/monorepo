import { SmilePlus, ThumbsUp } from "lucide-react";
import { Button, Menu, MenuCheckboxItem } from "@shepherdjerred/console-ui";
import { ForumEmojiSchema, type ForumEmoji } from "#shared/forum.ts";
import type { ForumReaction } from "./data.ts";

/** Upvote as a pressed toggle with its count. */
export function UpvoteButton({
  voted,
  count,
  disabled,
  onToggle,
}: {
  voted: boolean;
  count: number;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <Button aria-pressed={voted} disabled={disabled} onClick={onToggle}>
      <ThumbsUp aria-hidden="true" />
      Upvote
      {count > 0 && <span className="ui-mono">{count}</span>}
    </Button>
  );
}

/**
 * The reactions on a post or reply, each a pressed toggle with its count,
 * then a React menu holding every emoji as a checkbox item.
 */
export function EmojiReactionBar({
  reactions,
  writable,
  disabled = false,
  onToggle,
}: {
  reactions: readonly ForumReaction[];
  writable: boolean;
  disabled?: boolean;
  onToggle: (emoji: ForumEmoji, remove: boolean) => void;
}) {
  const reacted = new Set(
    reactions.filter((item) => item.viewerReacted).map((item) => item.emoji),
  );
  return (
    <>
      {reactions.map((reaction) => (
        <Button
          key={reaction.emoji}
          aria-pressed={reaction.viewerReacted}
          disabled={!writable || disabled}
          title={reaction.actorKeys.join(", ")}
          onClick={() => {
            onToggle(reaction.emoji, reaction.viewerReacted);
          }}
        >
          {reaction.emoji}
          <span className="ui-mono">{reaction.count}</span>
        </Button>
      ))}
      {writable && (
        <Menu
          label="Choose reaction"
          trigger={
            <Button disabled={disabled}>
              <SmilePlus aria-hidden="true" />
              React
            </Button>
          }
        >
          {ForumEmojiSchema.options.map((emoji) => (
            <MenuCheckboxItem
              key={emoji}
              checked={reacted.has(emoji)}
              disabled={disabled}
              onCheckedChange={(checked) => {
                onToggle(emoji, !checked);
              }}
            >
              {emoji}
            </MenuCheckboxItem>
          ))}
        </Menu>
      )}
    </>
  );
}
