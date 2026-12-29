import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import { ChevronDown, RefreshCw } from "lucide-react";
import {
  groupModelsByProvider,
  PickerMenu,
} from "#src/features/shell/picker-menu.tsx";

export function RetryModelMenu({
  parentMessageId,
  currentModelId,
  models,
  onRegenerate,
}: {
  readonly parentMessageId: string;
  readonly currentModelId: string | undefined;
  readonly models: readonly ModelOption[];
  readonly onRegenerate: (userMessageId: string, modelId?: string) => void;
}) {
  const groups = groupModelsByProvider(models);
  const retryButton = (
    <button
      type="button"
      className={
        groups.length > 0
          ? "iris-icon-btn iris-retry-main-btn"
          : "iris-icon-btn"
      }
      aria-label="Retry response"
      title="Retry response"
      onClick={() => {
        onRegenerate(parentMessageId);
      }}
    >
      <RefreshCw size={14} aria-hidden="true" />
    </button>
  );

  if (groups.length === 0) return retryButton;

  return (
    <div className="iris-retry-split">
      {retryButton}
      <PickerMenu
        ariaLabel="Retry response with another model"
        headerLabel="Retry with model"
        triggerTitle="Retry with another model"
        triggerClassName="iris-icon-btn iris-retry-caret-btn"
        triggerContent={<ChevronDown size={11} aria-hidden="true" />}
        groups={groups}
        value={currentModelId ?? ""}
        placement="down"
        onSelect={(pickedModelId) => {
          onRegenerate(parentMessageId, pickedModelId);
        }}
      />
    </div>
  );
}
