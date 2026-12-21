import { DiscordGuildIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  initialOnboardingState,
  onboardingReducer,
  progressStep,
  toTelemetryStep,
  type OnboardingState,
  type WizardStepKind,
} from "#src/lib/onboarding/onboarding-steps.ts";

function state(
  step: WizardStepKind,
  selectedGuildId: DiscordGuildId | null = DiscordGuildIdSchema.parse(
    "100000000000000001",
  ),
  conceptsBack: WizardStepKind = "install",
  doneBack: "auto-graph" | "subscribe-more" = "subscribe-more",
): OnboardingState {
  return {
    step,
    selectedGuildId,
    selectedExampleId: null,
    conceptsBack,
    doneBack,
  };
}

describe("onboardingReducer", () => {
  test("starts on install with no guild", () => {
    expect(initialOnboardingState).toEqual({
      step: "install",
      selectedGuildId: null,
      selectedExampleId: null,
      conceptsBack: "install",
      doneBack: "auto-graph",
    });
  });

  test("select-guild from install sets the guild and jumps to choose-mode", () => {
    const next = onboardingReducer(initialOnboardingState, {
      type: "select-guild",
      guildId: DiscordGuildIdSchema.parse("811701039680242114"),
    });
    expect(next).toEqual({
      step: "choose-mode",
      selectedGuildId: "811701039680242114",
      selectedExampleId: null,
      conceptsBack: "install",
      doneBack: "auto-graph",
    });
  });

  test("multi-guild: back from choose-mode returns to pick-guild", () => {
    const picking = onboardingReducer(initialOnboardingState, {
      type: "goto",
      step: "pick-guild",
    });
    expect(picking.step).toBe("pick-guild");
    const choosing = onboardingReducer(picking, {
      type: "select-guild",
      guildId: DiscordGuildIdSchema.parse("810138427507845904"),
    });
    expect(choosing.step).toBe("choose-mode");
    expect(choosing.conceptsBack).toBe("pick-guild");
    const back = onboardingReducer(choosing, { type: "back" });
    expect(back.step).toBe("pick-guild");
  });

  test("single-guild: back from choose-mode returns to install", () => {
    const choosing = onboardingReducer(initialOnboardingState, {
      type: "select-guild",
      guildId: DiscordGuildIdSchema.parse("810133610910723013"),
    });
    expect(choosing.step).toBe("choose-mode");
    const back = onboardingReducer(choosing, { type: "back" });
    expect(back.step).toBe("install");
  });

  test("choose-mode auto enters auto-graph -> done and backs cleanly", () => {
    const modeStep = state("choose-mode");
    const autoStep = onboardingReducer(modeStep, {
      type: "choose-mode",
      mode: "auto",
    });
    expect(autoStep.step).toBe("auto-graph");
    expect(autoStep.doneBack).toBe("auto-graph");

    const done = onboardingReducer(autoStep, { type: "next" });
    expect(done.step).toBe("done");

    const backFromDone = onboardingReducer(done, { type: "back" });
    expect(backFromDone.step).toBe("auto-graph");

    const backFromAuto = onboardingReducer(backFromDone, { type: "back" });
    expect(backFromAuto.step).toBe("choose-mode");
  });

  test("choose-mode manual enters subscribe-self -> subscribe-more -> done", () => {
    const modeStep = state("choose-mode");
    const selfStep = onboardingReducer(modeStep, {
      type: "choose-mode",
      mode: "manual",
    });
    expect(selfStep.step).toBe("subscribe-self");
    expect(selfStep.doneBack).toBe("subscribe-more");

    const moreStep = onboardingReducer(selfStep, { type: "next" });
    expect(moreStep.step).toBe("subscribe-more");

    const done = onboardingReducer(moreStep, { type: "next" });
    expect(done.step).toBe("done");

    // done has no forward step
    expect(onboardingReducer(done, { type: "next" }).step).toBe("done");
    expect(done.selectedGuildId).toBe("100000000000000001");
  });

  test("back chain walks manual done -> choose-mode -> install", () => {
    const steps: WizardStepKind[] = [
      "subscribe-more",
      "subscribe-self",
      "choose-mode",
      "install",
    ];
    let current: OnboardingState = state("done");
    for (const expected of steps) {
      current = onboardingReducer(current, { type: "back" });
      expect(current.step).toBe(expected);
    }
  });

  test("install next is a no-op (advances via select-guild)", () => {
    const next = onboardingReducer(initialOnboardingState, { type: "next" });
    expect(next).toEqual(initialOnboardingState);
  });

  test("choose routes to the build step and records the example", () => {
    const fromChoose = state("choose-extra");
    const report = onboardingReducer(fromChoose, {
      type: "choose",
      extra: "report",
      exampleId: "surrender",
    });
    expect(report.step).toBe("build-report");
    expect(report.selectedExampleId).toBe("surrender");
    const competition = onboardingReducer(fromChoose, {
      type: "choose",
      extra: "competition",
      exampleId: "yuumi",
    });
    expect(competition.step).toBe("build-competition");
    expect(competition.selectedExampleId).toBe("yuumi");
  });

  test("build steps go back to choose-extra", () => {
    expect(
      onboardingReducer(state("build-report"), { type: "back" }).step,
    ).toBe("choose-extra");
    expect(
      onboardingReducer(state("build-competition"), { type: "back" }).step,
    ).toBe("choose-extra");
  });

  test("done -> choose-extra via goto, back returns to done", () => {
    const choose = onboardingReducer(state("done"), {
      type: "goto",
      step: "choose-extra",
    });
    expect(choose.step).toBe("choose-extra");
    expect(onboardingReducer(choose, { type: "back" }).step).toBe("done");
  });
});

describe("progressStep and toTelemetryStep", () => {
  test("maps each step into 5 slots", () => {
    expect(progressStep("install")).toBe(1);
    expect(progressStep("pick-guild")).toBe(1);
    expect(progressStep("choose-mode")).toBe(2);
    expect(progressStep("concepts")).toBe(2);
    expect(progressStep("auto-graph")).toBe(3);
    expect(progressStep("subscribe-self")).toBe(3);
    expect(progressStep("subscribe-more")).toBe(4);
    expect(progressStep("done")).toBe(5);
    expect(progressStep("choose-extra")).toBe(5);
    expect(progressStep("build-report")).toBe(5);
    expect(progressStep("build-competition")).toBe(5);
  });

  test("maps local wizard steps to valid telemetry enum values", () => {
    expect(toTelemetryStep("choose-mode")).toBe("concepts");
    expect(toTelemetryStep("auto-graph")).toBe("subscribe-self");
    expect(toTelemetryStep("done")).toBe("done");
  });
});
