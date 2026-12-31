import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { announceStatus } from "#src/sync/announcer.ts";
import {
  followRun,
  isIrisApp,
  stopFollowing,
  supportsNativeAction,
} from "#src/sync/ios-bridge.ts";
import { pushToast } from "#src/sync/toast-store.ts";

export function IosRunControl({
  sessionId,
  messageId,
}: {
  readonly sessionId: string;
  readonly messageId: string | null;
}) {
  const [following, setFollowing] = useState<string | null>(null);
  const capability = useQuery({
    queryKey: ["iris-ios", "can-follow-run"],
    queryFn: () => supportsNativeAction("canFollowRun"),
    enabled: isIrisApp(),
    staleTime: Infinity,
  });
  const change = useMutation({
    mutationFn: async (target: string | null) => {
      await (target === null ? stopFollowing() : followRun(sessionId, target));
      return target;
    },
    onSuccess: (target) => {
      setFollowing(target);
      announceStatus(
        target === null
          ? "Stopped following."
          : "Following on the Lock Screen.",
      );
    },
    onError: () => {
      pushToast({
        message: "Could not update the Live Activity.",
        tone: "danger",
      });
    },
  });
  if (capability.data !== true || (messageId === null && following === null))
    return null;
  const stop =
    following !== null && (following === messageId || messageId === null);
  return (
    <div className="iris-message-meta">
      <button
        type="button"
        className="iris-btn iris-btn-secondary iris-btn-sm"
        disabled={change.isPending}
        onClick={() => {
          change.mutate(stop ? null : messageId);
        }}
      >
        {stop ? "Stop following" : "Follow on Lock Screen"}
      </button>
    </div>
  );
}
