import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  PageLoading,
  PageState,
} from "@scout-for-lol/design-system/domain/profile/page-states";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";

export function OnboardingLoading() {
  return (
    <OnboardingShell>
      <PageLoading shape="list" rows={3} label="Loading…" />
    </OnboardingShell>
  );
}

/** Setup could not read something it needs: say so, and offer the retry. */
export function OnboardingUnavailable(props: {
  title: string;
  onRetry: () => void;
  onSkip: () => void;
}) {
  return (
    <OnboardingShell onSkip={props.onSkip}>
      <PageState
        kind="unavailable"
        level={1}
        id="setup-unavailable"
        title={props.title}
        actions={
          <button
            type="button"
            className={chipVariants({ variant: "go" })}
            onClick={props.onRetry}
          >
            Retry
          </button>
        }
      />
    </OnboardingShell>
  );
}

export function OnboardingNoServer(props: { onBackToStart: () => void }) {
  return (
    <OnboardingShell>
      <PageState
        kind="not-found"
        level={1}
        id="setup-no-server"
        title="No server selected"
        actions={
          <button
            type="button"
            className={chipVariants({ variant: "go" })}
            onClick={props.onBackToStart}
          >
            Back to start
          </button>
        }
      />
    </OnboardingShell>
  );
}
