import { Link2 } from "lucide-react";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import type { ExploreChatActions } from "#src/components/explore/transcript/explore-transcript-actions.ts";

/**
 * Share, or once shared the fact that it is and its link. It sits under the
 * latest answer, so whoever shared a chat sees that while reading it.
 */
export function ExploreShareChip(props: { readonly chat: ExploreChatActions }) {
  const { chat } = props;
  return (
    <>
      <Chip disabled={chat.sharing} onClick={chat.onShare}>
        {chat.shared ? "Copy link" : "Share"}
      </Chip>
      {chat.shared && (
        <span className="inline-flex items-center gap-1.5 px-1 text-[0.9375rem] font-semibold text-scout-subtle">
          <Link2 className="size-4" aria-hidden="true" />
          Shared
        </span>
      )}
    </>
  );
}
