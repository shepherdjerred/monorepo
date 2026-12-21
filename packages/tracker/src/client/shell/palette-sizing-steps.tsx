import type { IconSlot } from "@shepherdjerred/console-ui";
import { Crosshair, Gauge, RotateCcw, Shapes, Zap } from "lucide-react";
import type { BulkChange } from "#client/data/bulk-changes.ts";
import { loadedIssue } from "#client/data/mutations.ts";
import { applyChange } from "#client/controls/issue-actions.ts";
import {
  effortOptions,
  impactOptions,
  kindOptions,
  parseEffort,
  parseImpact,
  parseIssueKind,
  parseUrgency,
  urgencyOptions,
} from "#client/controls/property-options.tsx";
import type { PaletteEntry, PaletteStep } from "./palette-steps.tsx";

function sizingStep(
  identifiers: string[],
  spec: {
    id: string;
    section: string;
    options: readonly { value: string; label: string; icon: IconSlot }[];
    current: (identifier: string) => string | null;
    change: (value: string) => BulkChange;
  },
): PaletteStep {
  const lower = spec.section.toLowerCase();
  return {
    id: spec.id,
    title: `Set ${lower}`,
    placeholder: `Change ${lower} to…`,
    entries: () =>
      spec.options.map((option) => ({
        id: `${spec.id}:${option.value === "" ? "none" : option.value}`,
        label: option.label,
        icon: option.icon,
        section: spec.section,
        checked: identifiers.every(
          (identifier) => (spec.current(identifier) ?? "") === option.value,
        ),
        run: () => {
          applyChange(identifiers, spec.change(option.value));
        },
      })),
  };
}

const kindStep = (identifiers: string[]): PaletteStep =>
  sizingStep(identifiers, {
    id: "kind",
    section: "Kind",
    options: kindOptions,
    current: (identifier) => loadedIssue(identifier).kind,
    change: (value) => ({
      kind: "issueKind",
      issueKind: parseIssueKind(value),
    }),
  });

const urgencyStep = (identifiers: string[]): PaletteStep =>
  sizingStep(identifiers, {
    id: "urgency",
    section: "Urgency",
    options: urgencyOptions,
    current: (identifier) => loadedIssue(identifier).urgency,
    change: (value) => ({ kind: "urgency", urgency: parseUrgency(value) }),
  });

const impactStep = (identifiers: string[]): PaletteStep =>
  sizingStep(identifiers, {
    id: "impact",
    section: "Impact",
    options: impactOptions,
    current: (identifier) => loadedIssue(identifier).impact,
    change: (value) => ({ kind: "impact", impact: parseImpact(value) }),
  });

const effortStep = (identifiers: string[]): PaletteStep =>
  sizingStep(identifiers, {
    id: "effort",
    section: "Effort",
    options: effortOptions,
    current: (identifier) => loadedIssue(identifier).effort,
    change: (value) => ({ kind: "effort", effort: parseEffort(value) }),
  });

const sizingEntrySpecs = [
  {
    id: "set-kind",
    label: "Set kind…",
    icon: () => <Shapes size={15} />,
    step: kindStep,
  },
  {
    id: "set-urgency",
    label: "Set urgency…",
    icon: () => <Zap size={15} />,
    step: urgencyStep,
  },
  {
    id: "set-impact",
    label: "Set impact…",
    icon: () => <Crosshair size={15} />,
    step: impactStep,
  },
  {
    id: "set-effort",
    label: "Set effort…",
    icon: () => <Gauge size={15} />,
    step: effortStep,
  },
] as const;

export function sizingEntries(
  identifiers: string[],
  section: string,
): PaletteEntry[] {
  return [
    ...sizingEntrySpecs.map(({ id, label, icon, step }) => ({
      id,
      label,
      icon: icon(),
      section,
      step: step(identifiers),
    })),
    ...(identifiers.some((identifier) => loadedIssue(identifier).priorityManual)
      ? [
          {
            id: "reset-priority-auto",
            label: "Reset priority to auto",
            icon: <RotateCcw size={15} />,
            section,
            run: () => {
              applyChange(identifiers, { kind: "priorityAuto" });
            },
          },
        ]
      : []),
  ];
}
