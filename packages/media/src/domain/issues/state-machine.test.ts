import { describe, expect, test } from "vitest";
import {
  ISSUE_CATEGORIES,
  ISSUE_CATEGORY_INFO,
  ISSUE_EVENT_KINDS,
  ISSUE_STATE_LABELS,
  ISSUE_STATES,
  ISSUE_TRANSITIONS,
  InvalidIssueTransitionError,
  allowedNextIssueStates,
  assertIssueTransition,
  canReporterTransitionIssueState,
  canTransitionIssueState,
  isActiveIssueState,
  isTerminalIssueState,
  type IssueState,
} from "./state-machine.ts";

describe("domain/issues formal state machine", () => {
  test("rejects every self-transition", () => {
    for (const state of ISSUE_STATES) {
      expect(canTransitionIssueState(state, state)).toBe(false);
      expect(() => {
        assertIssueTransition(state, state);
      }).toThrow(InvalidIssueTransitionError);
    }
  });

  test("validates every (from, to) pair exhaustively against the transition graph", () => {
    const expected: Record<IssueState, readonly IssueState[]> = {
      open: ["acknowledged", "triaging", "resolved", "wont_fix"],
      acknowledged: ["triaging", "resolved", "wont_fix", "open"],
      triaging: ["resolved", "wont_fix", "acknowledged"],
      resolved: ["open"],
      wont_fix: ["open"],
    };

    for (const from of ISSUE_STATES) {
      expect(allowedNextIssueStates(from)).toEqual(expected[from]);
      expect(ISSUE_TRANSITIONS[from]).toEqual(expected[from]);

      for (const to of ISSUE_STATES) {
        const shouldAllow = expected[from].includes(to);
        expect(canTransitionIssueState(from, to), `${from} -> ${to}`).toBe(
          shouldAllow,
        );
        if (shouldAllow) {
          expect(() => {
            assertIssueTransition(from, to);
          }).not.toThrow();
        } else {
          let caught: unknown;
          try {
            assertIssueTransition(from, to);
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(InvalidIssueTransitionError);
          if (caught instanceof InvalidIssueTransitionError) {
            expect(caught.code).toBe("invalid_issue_transition");
            expect(caught.from).toBe(from);
            expect(caught.to).toBe(to);
          }
        }
      }
    }
  });

  test("enforces terminal and active state classification", () => {
    expect(isActiveIssueState("open")).toBe(true);
    expect(isActiveIssueState("acknowledged")).toBe(true);
    expect(isActiveIssueState("triaging")).toBe(true);
    expect(isActiveIssueState("resolved")).toBe(false);
    expect(isActiveIssueState("wont_fix")).toBe(false);

    expect(isTerminalIssueState("resolved")).toBe(true);
    expect(isTerminalIssueState("wont_fix")).toBe(true);
    expect(isTerminalIssueState("open")).toBe(false);
    expect(isTerminalIssueState("acknowledged")).toBe(false);
    expect(isTerminalIssueState("triaging")).toBe(false);
  });

  test("restricts reporter transitions strictly to reopening terminal issues", () => {
    for (const from of ISSUE_STATES) {
      for (const to of ISSUE_STATES) {
        const allowed =
          (from === "resolved" || from === "wont_fix") && to === "open";
        expect(
          canReporterTransitionIssueState(from, to),
          `reporter ${from} -> ${to}`,
        ).toBe(allowed);
      }
    }
  });

  test("defines complete category metadata, state labels, and event kinds", () => {
    expect(ISSUE_CATEGORIES).toHaveLength(7);
    for (const category of ISSUE_CATEGORIES) {
      const info = ISSUE_CATEGORY_INFO[category];
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.description.length).toBeGreaterThan(0);
      expect(info.triageHint.length).toBeGreaterThan(0);
    }

    for (const state of ISSUE_STATES) {
      expect(ISSUE_STATE_LABELS[state].length).toBeGreaterThan(0);
    }

    expect(ISSUE_EVENT_KINDS).toEqual([
      "created",
      "state_changed",
      "comment",
      "remediation_triggered",
    ]);
  });
});
