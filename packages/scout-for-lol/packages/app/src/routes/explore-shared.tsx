import { useEffect, useState } from "react";
import { useParams } from "react-router";
import {
  ExploreSharedPage,
  type SharedChatState,
} from "#src/components/explore/page/explore-shared-page.tsx";
import { fetchSharedTranscript } from "#src/lib/explore/explore-stream.ts";

/**
 * The read-only view of a shared conversation.
 *
 * Mounted outside RequireSession: a share link has to work for someone with
 * no Scout account, which is the whole point of sharing one. It renders the
 * frozen turns exactly as stored — no queries run here.
 */
export function ExploreShared() {
  const { shareToken } = useParams();
  // Keyed on shareToken so switching tokens immediately clears any previous
  // error or transcript without calling setState synchronously in an effect.
  const [loaded, setLoaded] = useState<{
    token: string;
    state: SharedChatState;
  } | null>(null);

  useEffect(() => {
    if (shareToken === undefined) {
      return;
    }
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      try {
        const transcript = await fetchSharedTranscript(
          shareToken,
          controller.signal,
        );
        setLoaded({
          token: shareToken,
          state: { status: "ready", transcript },
        });
      } catch (loadError) {
        if (controller.signal.aborted) {
          return;
        }
        setLoaded({
          token: shareToken,
          state: {
            status: "error",
            message:
              loadError instanceof Error
                ? loadError.message
                : String(loadError),
          },
        });
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [shareToken]);

  return (
    <ExploreSharedPage
      state={sharedState(shareToken, loaded)}
      shareToken={shareToken ?? null}
    />
  );
}

function sharedState(
  shareToken: string | undefined,
  loaded: { token: string; state: SharedChatState } | null,
): SharedChatState {
  if (shareToken === undefined) {
    return {
      status: "error",
      message: "This link is missing its conversation.",
    };
  }
  return loaded?.token === shareToken ? loaded.state : { status: "loading" };
}
