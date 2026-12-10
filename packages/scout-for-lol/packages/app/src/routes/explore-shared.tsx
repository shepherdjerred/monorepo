import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { ExploreTranscript as Transcript } from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import { ExploreTranscript } from "#src/components/explore/transcript/explore-transcript.tsx";
import { SectionSkeleton } from "#src/components/chrome/section-skeleton.tsx";
import { fetchSharedTranscript } from "#src/lib/explore/explore-stream.ts";

/**
 * The read-only view of a shared conversation.
 *
 * Mounted outside RequireSession: a share link has to work for someone with
 * no Scout account, which is the whole point of sharing one. It renders the
 * frozen turns exactly as stored — no queries run here — and offers a sign-in
 * path for a visitor who wants to ask their own questions.
 */
type SharedState =
  | { token: string; transcript: Transcript; error: null }
  | { token: string; transcript: null; error: string };

export function ExploreShared() {
  const { shareToken } = useParams();
  // Keyed on shareToken so switching tokens immediately clears any previous
  // error or transcript without calling setState synchronously in an effect.
  const [loaded, setLoaded] = useState<SharedState | null>(null);

  useEffect(() => {
    if (shareToken === undefined) {
      return;
    }
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      try {
        const next = await fetchSharedTranscript(shareToken, controller.signal);
        setLoaded({ token: shareToken, transcript: next, error: null });
      } catch (loadError) {
        if (controller.signal.aborted) {
          return;
        }
        setLoaded({
          token: shareToken,
          transcript: null,
          error:
            loadError instanceof Error ? loadError.message : String(loadError),
        });
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [shareToken]);

  const error =
    shareToken === undefined
      ? "This link is missing its conversation."
      : loaded?.token === shareToken
        ? loaded.error
        : null;
  const transcript =
    shareToken !== undefined && loaded?.token === shareToken
      ? loaded.transcript
      : null;

  if (error !== null) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 px-6 py-8 sm:px-8 sm:py-12">
        <h1 className="text-xl font-semibold tracking-tight">
          Conversation unavailable
        </h1>
        <p className="text-sm text-scout-subtle">{error}</p>
        <Button asChild variant="outline" size="sm">
          <Link to="/explore">Go to Explore</Link>
        </Button>
      </div>
    );
  }

  if (transcript === null) {
    return (
      <div className="p-6">
        <SectionSkeleton />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-6 py-8 sm:px-8 sm:py-12">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">
          {transcript.conversation.title}
        </h1>
        <p className="text-xs text-scout-subtle">
          A shared Scout Explore conversation. The results are a snapshot from
          when it was asked.
        </p>
      </header>

      <ExploreTranscript
        messages={transcript.messages}
        showRawTrace
        conversationId={transcript.conversation.id}
        shareToken={shareToken ?? null}
      />

      <footer className="border-t pt-4">
        <p className="text-sm text-scout-subtle">
          Want to ask your own questions of Scout&apos;s match data?
        </p>
        <Button asChild size="sm" className="mt-2">
          <Link to="/explore">Open Explore</Link>
        </Button>
      </footer>
    </div>
  );
}
