import { Temporal } from "@js-temporal/polyfill";
import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { describe, expect, it } from "vitest";

import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";
import { volumeRenovateFacet } from "#test-fixtures/renovate-volume";

import { groupCommands } from "./renovate-group-facts.ts";
import { inTab } from "./renovate-group-state.ts";
import {
  groupUpdates,
  visibleGroups,
  type VisibleGroup,
} from "./renovate-groups.ts";
import { buildRankedRows } from "#client/ops/pages/renovate-ranking-rows.ts";

const NOW = Temporal.Instant.from("2026-11-26T12:00:00Z").epochMilliseconds;
const ISSUE = "toolkit tracker issue create --team SJ --title";

function groupsOf(
  edit: (update: RankedRenovateUpdate) => RankedRenovateUpdate = (update) =>
    update,
): VisibleGroup[] {
  const base = FIXTURE_OPS_FACETS.renovate;
  if (base === undefined) throw new Error("Missing Renovate fixture");
  const { ranking, enrichmentByCandidate } = volumeRenovateFacet(base, NOW);
  if (ranking === undefined) throw new Error("Missing ranking");
  const { snapshot } = ranking;
  const candidates = snapshot.candidates.map((update) => edit(update));
  return visibleGroups(
    groupUpdates(
      buildRankedRows(
        { ...ranking, snapshot: { ...snapshot, candidates } },
        enrichmentByCandidate,
        false,
        NOW,
      ),
    ),
    () => true,
  );
}

function commandsFor(name: string): string[] {
  const group = groupsOf().find((candidate) => candidate.name === name);
  if (group === undefined) throw new Error(`No group named ${name}`);
  return groupCommands(group);
}

describe("commands to copy", () => {
  it("offers a health check for an open pull request", () => {
    expect(commandsFor("library-002")).toEqual(["toolkit pr health 5165"]);
  });

  it("offers an issue for updates a person can act on", () => {
    expect(commandsFor("Forum security announcement")).toEqual([
      `${ISSUE} 'Review Forum security announcement (10)'`,
    ]);
    expect(commandsFor("waited-out")).toEqual([
      `${ISSUE} 'Update waited-out 1.4.2 → 1.5.0'`,
    ]);
  });

  it("keeps the issue for updates whose pull request is closed or missing", () => {
    // #5160 is closed, so it gets no health check and still needs an issue.
    expect(commandsFor("@forms/*")).toEqual([
      "toolkit pr health 5170",
      "toolkit pr health 5171",
      `${ISSUE} 'Update @forms/* (2 updates)'`,
    ]);
  });

  it("offers nothing when every update can only wait", () => {
    const waiting = groupsOf().filter(({ rows }) =>
      rows.every((row) => inTab(row, "baking")),
    );
    expect(waiting.length).toBeGreaterThan(100);
    expect(waiting.flatMap((group) => groupCommands(group))).toEqual([]);
  });
});

/** Prints each argument on its own line instead of running the real tool. */
const SHELLS: readonly {
  readonly name: string;
  readonly run: (command: string) => string[];
  readonly stdin?: (command: string) => string;
}[] = [
  {
    name: "sh",
    run: (command: string) => [
      "sh",
      "-c",
      String.raw`toolkit() { printf '%s\n' "$@"; }; ${command}`,
    ],
  },
  ...["pwsh", "powershell"].map((name) => ({
    name,
    run: (command: string) => [
      name,
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[Console]::OutputEncoding = [Text.Encoding]::UTF8; function toolkit { $args }; ${command}`,
    ],
  })),
  {
    name: "fish",
    // Read from stdin: on Windows fish is a `.cmd`, which takes no such text.
    run: () => ["fish", "--no-config"],
    stdin: (command: string) =>
      String.raw`function toolkit; printf '%s\n' $argv; end; ${command}`,
  },
].filter(({ name }) => Bun.which(name) !== null);

/** The one command for an update whose package has this name. */
function commandFor(packageName: string): string {
  const group = groupsOf((update) =>
    update.name === "schema-kit"
      ? {
          ...update,
          targets: update.targets.map((target) => ({
            ...target,
            packageName,
          })),
        }
      : update,
  ).find(({ rows }) =>
    rows.some(({ candidate }) => candidate.name === "schema-kit"),
  );
  const [command, ...others] = group === undefined ? [] : groupCommands(group);
  if (command === undefined || others.length > 0) {
    throw new Error("Expected one command");
  }
  return command;
}

describe("a hostile upstream name", () => {
  const HOSTILE = [
    `kit'; echo pwned; '`,
    `kit"; echo pwned; "`,
    "kit’; echo pwned; ‘ ‚ ‛ “ ” „",
    String.raw`kit\'; echo pwned #`,
    "kit`necho pwned $(echo pwned) $HOME ${env:PATH}",
    "kit\necho pwned\r\u{2028}\u{200B}",
  ];

  it.each(HOSTILE)("has no character a shell reads in quotes: %j", (name) => {
    const command = commandFor(name);
    expect(command.startsWith(`${ISSUE} 'Update kit`)).toBe(true);
    expect(command.endsWith("4.1.0 → 4.2.0'")).toBe(true);
    expect(command.slice(ISSUE.length + 2, -1)).not.toMatch(
      /["'`\\\u{2018}-\u{201F}\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u,
    );
  });

  it("is tested in at least one real shell", () => {
    expect(SHELLS.length).toBeGreaterThan(0);
  });

  describe.each(SHELLS)("in $name", ({ run, stdin }) => {
    it.each(HOSTILE)(
      "stays one title: %j",
      async (name) => {
        const command = commandFor(name);
        const child = Bun.spawn(run(command), {
          stdin: new Blob([stdin?.(command) ?? ""]),
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        const [output, errors] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect(errors).toBe("");
        expect(output.trimEnd().split(/\r?\n/u)).toEqual([
          ...ISSUE.split(" ").slice(1),
          command.slice(ISSUE.length + 2, -1),
        ]);
      },
      30_000,
    );
  });
});
