import { useId } from "react";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import type { ExtraChoice } from "#src/lib/onboarding/onboarding-steps.ts";
import {
  COMPETITION_EXAMPLES,
  REPORT_EXAMPLES,
} from "#src/lib/onboarding/onboarding-examples.ts";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";

type Option = {
  value: ExtraChoice;
  title: string;
  examples: { id: string; label: string }[];
};

const OPTIONS: Option[] = [
  { value: "report", title: "Reports", examples: REPORT_EXAMPLES },
  {
    value: "competition",
    title: "Competitions",
    examples: COMPETITION_EXAMPLES,
  },
];

export function OnboardingChooseExtraStep(props: {
  onChoose: (extra: ExtraChoice, exampleId: string) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  return (
    <OnboardingShell title="Report or competition?" onSkip={props.onSkip}>
      <div className="grid gap-4 sm:grid-cols-2">
        {OPTIONS.map((option) => (
          <ExampleList
            key={option.value}
            option={option}
            onChoose={props.onChoose}
          />
        ))}
      </div>
      <div>
        <button
          type="button"
          className={chipVariants({ variant: "ghost" })}
          onClick={props.onBack}
        >
          Back
        </button>
      </div>
    </OnboardingShell>
  );
}

function ExampleList(props: {
  option: Option;
  onChoose: (extra: ExtraChoice, exampleId: string) => void;
}) {
  const headingId = useId();
  return (
    <Panel asChild className="grid content-start gap-3 p-5">
      <section aria-labelledby={headingId}>
        <h2 id={headingId} className={SECTION_HEADING}>
          {props.option.title}
        </h2>
        {props.option.examples.map((example) => (
          <button
            key={example.id}
            type="button"
            // A long example name wraps instead of leaving the panel.
            className={`${chipVariants({ variant: "default" })} h-auto! min-h-11 py-2! leading-snug! whitespace-normal!`}
            onClick={() => {
              props.onChoose(props.option.value, example.id);
            }}
          >
            {example.label}
          </button>
        ))}
      </section>
    </Panel>
  );
}
