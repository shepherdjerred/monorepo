import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import { ChevronDown, RefreshCw } from "lucide-react";
import {
  groupModelsByProvider,
  PickerMenu,
} from "#src/features/shell/picker-menu.tsx";
import { isModelBlocked } from "#src/features/shell/provider-limits.ts";
import { useProviderLimits } from "#src/features/shell/shell-actions-context.tsx";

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
  const providerLimits = useProviderLimits();
  const groups = groupModelsByProvider(models, providerLimits);
  const currentModel = models.find((m) => m.id === currentModelId);
  const currentBlocked = isModelBlocked(
    currentModel,
    providerLimits,
    currentModelId,
  );
  const retryTooltip = currentBlocked
    ? `${currentModel?.displayName ?? "Provider"} cap reached — pick another model`
    : "Retry response";
  const retryButton = (
    <button
      type="button"
      className={
        groups.length > 0
          ? "iris-icon-btn iris-retry-main-btn"
          : "iris-icon-btn"
      }
      aria-label={retryTooltip}
      aria-disabled={currentBlocked || undefined}
      data-iris-tooltip={retryTooltip}
      onClick={() => {
        if (currentBlocked) return;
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
