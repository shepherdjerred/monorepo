import {
  ResearchModeSchema,
  type ResearchMode,
} from "@shepherdjerred/iris-protocol/sessions";
import { ChevronDown, Microscope } from "lucide-react";
import { useEffect } from "react";
import {
  PickerMenu,
  type PickerMenuGroup,
} from "#src/features/shell/picker-menu.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export const RESEARCH_MODE_EVENT = "iris:set-research-mode";

export type ResearchModeOption = {
  readonly value: ResearchMode;
  readonly label: string;
  readonly description: string;
};

export const RESEARCH_MODE_OPTIONS: readonly ResearchModeOption[] = [
  {
    value: "off",
    label: "Off",
    description: "Normal assistant mode",
  },
  {
    value: "quick",
    label: "Quick",
    description: "1–2 parallel workers, fast synthesis",
  },
  {
    value: "standard",
    label: "Standard",
    description: "3–5 workers, editable plan & verification",
  },
  {
    value: "deep",
    label: "Deep",
    description: "5–8 workers, exhaustive multi-pass report",
  },
];

const RESEARCH_SHORT_LABELS: Readonly<Record<ResearchMode, string>> = {
  off: "Off",
  quick: "Quick",
  standard: "Standard",
  deep: "Deep",
};

const RESEARCH_MENU_GROUPS: readonly PickerMenuGroup[] = [
  {
    label: "Research mode",
    options: RESEARCH_MODE_OPTIONS.map((opt) => ({
      value: opt.value,
      label: opt.label,
      description: opt.description,
    })),
  },
];

export function formatResearchModePillLabel(mode: ResearchMode): string {
  if (mode === "off") return "Research";
  return `Research · ${RESEARCH_SHORT_LABELS[mode]}`;
}

export function resolveResearchModeEvent(
  current: ResearchMode,
  requested: ResearchMode,
): ResearchMode {
  if (requested === "off") return "off";
  if (current === "off") return requested;
  if (current === requested) {
    if (current === "quick") return "standard";
    if (current === "standard") return "deep";
    return "off";
  }
  if (requested === "standard" && current === "deep") return "off";
  return requested;
}

function readResearchModeEventDetail(event: Event): ResearchMode | null {
  if (!(event instanceof CustomEvent)) return null;
  const detail: unknown = event.detail;
  if (typeof detail !== "object" || detail === null) return null;
  const rawMode: unknown = Reflect.get(detail, "mode");
  const parsed = ResearchModeSchema.safeParse(rawMode);
  return parsed.success ? parsed.data : null;
}

export function ResearchModeControl(props: {
  readonly researchMode: ResearchMode;
  readonly onSelectResearchMode: (mode: ResearchMode) => void;
}) {
  const { researchMode, onSelectResearchMode } = props;
  const latestRef = useLatestRef({ researchMode, onSelectResearchMode });

  useEffect(() => {
    const handleEvent = (event: Event) => {
      const requested = readResearchModeEventDetail(event);
      if (requested === null) return;
      const { researchMode: current, onSelectResearchMode: onSelect } =
        latestRef.current;
      const next = resolveResearchModeEvent(current, requested);
      onSelect(next);
      announceStatus(
        next === "off"
          ? "Research mode off."
          : `Research mode set to ${RESEARCH_SHORT_LABELS[next]}.`,
      );
      const input = document.querySelector("#iris-composer-input");
      if (input instanceof HTMLElement) input.focus();
    };
    globalThis.addEventListener(RESEARCH_MODE_EVENT, handleEvent);
    return () => {
      globalThis.removeEventListener(RESEARCH_MODE_EVENT, handleEvent);
    };
  }, [latestRef]);

  const pillLabel = formatResearchModePillLabel(researchMode);
  const active = researchMode !== "off";
  const ariaLabel = active
    ? `${pillLabel} — change research mode`
    : "Research — off, choose research mode";

  return (
    <PickerMenu
      id="iris-research-mode-select"
      ariaLabel={ariaLabel}
      triggerTitle={
        active
          ? `${pillLabel} — multi-agent research active`
          : "Enable parallel multi-agent research (/research)"
      }
      triggerClassName={
        active
          ? "iris-picker-trigger iris-research-pill is-active"
          : "iris-picker-trigger iris-picker-trigger-muted iris-research-pill"
      }
      triggerContent={
        <>
          <Microscope
            size={14}
            className="iris-research-pill-icon"
            aria-hidden="true"
          />
          <span className="iris-research-pill-label">{pillLabel}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </>
      }
      groups={RESEARCH_MENU_GROUPS}
      value={researchMode}
      placement="up"
      onSelect={(raw) => {
        const parsed = ResearchModeSchema.safeParse(raw);
        if (parsed.success) onSelectResearchMode(parsed.data);
      }}
    />
  );
}
