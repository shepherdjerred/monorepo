import type { SessionReasoningEffort } from "@shepherdjerred/iris-protocol/sessions";
import { ChevronDown } from "lucide-react";
import {
  NativeSelectMenu,
  PickerMenu,
  supportsBaseSelect,
  type PickerMenuGroup,
} from "#src/features/shell/picker-menu.tsx";

export type EffortTier = Exclude<SessionReasoningEffort, "auto">;
export const DEFAULT_EFFORT_TIERS: readonly EffortTier[] = [
  "low",
  "medium",
  "high",
];

const EFFORT_LABELS: Readonly<Record<SessionReasoningEffort, string>> = {
  auto: "Auto",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

const EFFORT_LOOKUP: Readonly<Record<string, SessionReasoningEffort>> = {
  auto: "auto",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

export function EffortPicker(p: {
  readonly effortTiers: readonly EffortTier[];
  readonly reasoningEffort: SessionReasoningEffort;
  readonly onSelectReasoningEffort: (effort: SessionReasoningEffort) => void;
}) {
  const tiers = p.effortTiers.length > 0 ? p.effortTiers : DEFAULT_EFFORT_TIERS;
  const eff: SessionReasoningEffort =
    p.reasoningEffort === "auto" || tiers.includes(p.reasoningEffort)
      ? p.reasoningEffort
      : "auto";
  const label = EFFORT_LABELS[eff];
  const groups: readonly PickerMenuGroup[] = [
    {
      label: "Thinking effort",
      options: [
        { value: "auto", label: "Auto" },
        ...tiers.map((t) => ({ value: t, label: EFFORT_LABELS[t] })),
      ],
    },
  ];
  const onSelect = (raw: string) => {
    const parsed = EFFORT_LOOKUP[raw];
    if (parsed !== undefined) p.onSelectReasoningEffort(parsed);
  };
  const shared = {
    id: "iris-effort-select",
    ariaLabel: `Thinking effort: ${label}`,
    groups,
    value: eff,
    onSelect,
  };
  if (supportsBaseSelect()) {
    return (
      <NativeSelectMenu
        {...shared}
        name="effort"
        className="iris-native-select iris-composer-select iris-composer-select-muted"
      />
    );
  }
  return (
    <PickerMenu
      {...shared}
      triggerClassName="iris-picker-trigger iris-picker-trigger-muted"
      triggerContent={
        <>
          <span>{label}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </>
      }
      placement="up"
    />
  );
}
