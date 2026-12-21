import type { DiscordGuildId, OnboardingStepKind } from "@scout-for-lol/data";
import { match } from "ts-pattern";

/**
 * The guided new-user wizard lets users pick between Automatic Setup (50-match
 * social graph discovery) and Manual Setup (track yourself, then add friends),
 * with an optional branch at the end (report vs competition).
 *
 * `OnboardingStepKind` in `@scout-for-lol/data` holds the backend's bounded
 * Prometheus funnel labels; `WizardStepKind` extends it with the interactive
 * setup steps and maps cleanly via {@link toTelemetryStep}.
 */

export type WizardStepKind = OnboardingStepKind | "choose-mode" | "auto-graph";

export type SetupMode = "auto" | "manual";

export type ExtraChoice = "report" | "competition";

export type OnboardingState = {
  step: WizardStepKind;
  selectedGuildId: DiscordGuildId | null;
  // Example preset picked on the "Report or competition?" page, used to
  // seed the build form.
  selectedExampleId: string | null;
  // Which step `back` from `choose-mode` (or legacy `concepts`) should return
  // to: `install` (single-guild / deep-link) or `pick-guild` (multi-guild).
  conceptsBack: WizardStepKind;
  // Which step `back` from `done` should return to: `auto-graph` or `subscribe-more`.
  doneBack: "auto-graph" | "subscribe-more";
};

export type OnboardingEvent =
  | { type: "next" }
  | { type: "back" }
  | { type: "goto"; step: WizardStepKind }
  | { type: "select-guild"; guildId: DiscordGuildId }
  | { type: "choose-mode"; mode: SetupMode }
  | { type: "choose"; extra: ExtraChoice; exampleId: string };

export const initialOnboardingState: OnboardingState = {
  step: "install",
  selectedGuildId: null,
  selectedExampleId: null,
  conceptsBack: "install",
  doneBack: "auto-graph",
};

/**
 * Map a wizard step to the backend's bounded `OnboardingStepKind` telemetry
 * enum so funnel metrics remain valid without widening Prometheus cardinality.
 */
export function toTelemetryStep(step: WizardStepKind): OnboardingStepKind {
  return match(step)
    .returnType<OnboardingStepKind>()
    .with("choose-mode", () => "concepts")
    .with("auto-graph", () => "subscribe-self")
    .otherwise((existing) => existing);
}

// Steps reached via the linear "next" button. `install` / `pick-guild`
// advance through `select-guild`; `choose-mode` advances through `choose-mode`;
// the branch + done steps advance through their own explicit events.
const FORWARD: Record<WizardStepKind, WizardStepKind | null> = {
  install: null,
  "pick-guild": null,
  "choose-mode": null,
  concepts: "subscribe-self",
  "auto-graph": "done",
  "subscribe-self": "subscribe-more",
  "subscribe-more": "done",
  done: null,
  "choose-extra": null,
  "build-report": null,
  "build-competition": null,
};

// `choose-mode`, `concepts`, and `done` have path-dependent back targets read
// from `state.conceptsBack` and `state.doneBack`.
const BACK: Record<
  Exclude<WizardStepKind, "choose-mode" | "concepts" | "done">,
  WizardStepKind | null
> = {
  install: null,
  "pick-guild": "install",
  "auto-graph": "choose-mode",
  "subscribe-self": "choose-mode",
  "subscribe-more": "subscribe-self",
  "choose-extra": "done",
  "build-report": "choose-extra",
  "build-competition": "choose-extra",
};

export function onboardingReducer(
  state: OnboardingState,
  event: OnboardingEvent,
): OnboardingState {
  return match(event)
    .with({ type: "next" }, (): OnboardingState => {
      const next = FORWARD[state.step];
      return next === null ? state : { ...state, step: next };
    })
    .with({ type: "back" }, (): OnboardingState => {
      const prev =
        state.step === "choose-mode" || state.step === "concepts"
          ? state.conceptsBack
          : state.step === "done"
            ? state.doneBack
            : BACK[state.step];
      return prev === null ? state : { ...state, step: prev };
    })
    .with({ type: "goto" }, (e): OnboardingState => ({
      ...state,
      step: e.step,
    }))
    .with({ type: "select-guild" }, (e): OnboardingState => ({
      ...state,
      step: "choose-mode",
      selectedGuildId: e.guildId,
      // Remember where we picked the guild so `back` from choose-mode returns
      // there: `pick-guild` (multi-guild) or `install` (single-guild).
      conceptsBack: state.step === "pick-guild" ? "pick-guild" : "install",
    }))
    .with({ type: "choose-mode" }, (e): OnboardingState => ({
      ...state,
      step: e.mode === "auto" ? "auto-graph" : "subscribe-self",
      doneBack: e.mode === "auto" ? "auto-graph" : "subscribe-more",
    }))
    .with({ type: "choose" }, (e): OnboardingState => ({
      ...state,
      step: e.extra === "report" ? "build-report" : "build-competition",
      selectedExampleId: e.exampleId,
    }))
    .exhaustive();
}

export const TOTAL_PROGRESS_STEPS = 5;

/** 1-based progress slot for the wizard's progress bar. */
export function progressStep(step: WizardStepKind): number {
  return match(step)
    .with("install", "pick-guild", () => 1)
    .with("choose-mode", "concepts", () => 2)
    .with("auto-graph", "subscribe-self", () => 3)
    .with("subscribe-more", () => 4)
    .with("done", "choose-extra", "build-report", "build-competition", () => 5)
    .exhaustive();
}

export function progressLabel(step: WizardStepKind): string {
  return match(step)
    .with("install", "pick-guild", () => "Add Scout")
    .with("choose-mode", () => "Setup mode")
    .with("concepts", () => "How it works")
    .with("auto-graph", () => "Find your squad")
    .with("subscribe-self", () => "Track yourself")
    .with("subscribe-more", () => "Add friends")
    .with(
      "done",
      "choose-extra",
      "build-report",
      "build-competition",
      () => "Finish",
    )
    .exhaustive();
}
