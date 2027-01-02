import type { DiscordGuildId, DiscordChannelId } from "@scout-for-lol/data";
import { useRef } from "react";
import { Button } from "@scout-for-lol/design-system/components/button";
import { OnboardingStepFrame } from "#src/components/onboarding/onboarding-step-frame.tsx";
import { FriendlyPageLoading } from "#src/components/friendly-page.tsx";
import {
  NewReportForm,
  RiotIdError,
  useNewReport,
  useReportChoices,
} from "#src/components/report/new-report-form.tsx";
import {
  UnsavedFormDialog,
  useUnsavedForm,
  useUnsavedFormTransition,
} from "#src/hooks/use-unsaved-form.tsx";

const TITLE = "Set up a report";

export function OnboardingReportStep(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  exampleId: string | null;
  onCreated: (reportId: number) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const { loading, error, retry, choices } = useReportChoices(props.guildId);
  const saved = useRef(false);
  const report = useNewReport({
    guildId: props.guildId,
    choices,
    channels: props.channels,
    initialPreset: props.exampleId,
    onCreated: (reportId) => {
      saved.current = true;
      props.onCreated(reportId);
    },
  });
  const transition = useUnsavedFormTransition(report.isDirty, report.pending);
  const blocker = useUnsavedForm(
    report.isDirty,
    report.pending,
    () => saved.current || transition.isNavigationAllowed(),
  );
  const back = () => {
    transition.request(props.onBack);
  };

  return (
    <OnboardingStepFrame
      title={TITLE}
      hasChannels={props.channels.length > 0}
      onBack={back}
      onSkip={() => {
        transition.request(props.onSkip);
      }}
    >
      {loading ? (
        <FriendlyPageLoading rows={3} />
      ) : (
        <div className="grid min-w-0 gap-4">
          <RiotIdError error={error} onRetry={retry} />
          <NewReportForm
            report={report}
            choices={choices}
            channels={props.channels}
            back={
              <Button variant="ghost" type="button" onClick={back}>
                Back
              </Button>
            }
          />
        </div>
      )}
      <UnsavedFormDialog blocker={blocker} />
      {transition.dialog}
    </OnboardingStepFrame>
  );
}
