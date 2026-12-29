import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import { RefreshCw } from "lucide-react";

export function resolveMessageErrorText(
  message: ActiveBranchEntry["message"],
): string {
  const direct = message.errorText?.trim();
  if (direct !== undefined && direct !== "") return direct;
  return "This response failed to complete.";
}

export function MessageOutcomeBanner({
  message,
  hasActivitySegments,
  hasContentSegments,
  onRegenerate,
}: {
  readonly message: ActiveBranchEntry["message"];
  readonly hasActivitySegments: boolean;
  readonly hasContentSegments: boolean;
  readonly onRegenerate: (userMessageId: string, modelId?: string) => void;
}) {
  if (message.status === "error") {
    const parentId = message.parentMessageId;
    return (
      <div className="iris-error-banner iris-message-error-banner" role="alert">
        <span>{resolveMessageErrorText(message)}</span>
        {parentId === null ? null : (
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={() => {
              onRegenerate(parentId);
            }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Retry
          </button>
        )}
      </div>
    );
  }
  if (
    hasActivitySegments &&
    !hasContentSegments &&
    message.status === "complete"
  ) {
    return (
      <p className="iris-message-empty-reply">Completed without a reply.</p>
    );
  }
  return null;
}
