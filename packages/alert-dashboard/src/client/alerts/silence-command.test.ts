import { describe, expect, it } from "vitest";

import {
  alertInspectCommand,
  alertsListCommand,
  silenceCommand,
} from "./silence-command.ts";
import { alertsSearch } from "#client/routes/search.ts";

const PREFIX = [
  "kubectl --context admin@torvalds -n prometheus exec",
  "alertmanager-prometheus-kube-prometheus-alertmanager-0 -c alertmanager --",
  "amtool --alertmanager.url=http://127.0.0.1:9093 silence add",
  "--duration=2h --author=operator '--comment=Hub alert alert_1'",
].join(" ");

function matchersFor(labels: Readonly<Record<string, string>>): string {
  const command = silenceCommand({ id: "alert_1", labels });
  if (command === null) throw new Error("expected a command");
  expect(command.startsWith(`${PREFIX} `)).toBe(true);
  return command.slice(PREFIX.length + 1);
}

describe("silenceCommand", () => {
  it("matches every label exactly", () => {
    expect(matchersFor({ alertname: "DiskFull", namespace: "storage" })).toBe(
      `'alertname="DiskFull"' 'namespace="storage"'`,
    );
  });

  it("keeps shell syntax in a label value literal", () => {
    expect(matchersFor({ job: "$(id) `id` $HOME; a && b | c > d" })).toBe(
      `'job="$(id) \`id\` $HOME; a && b | c > d"'`,
    );
  });

  // Each expected argument was decoded by bash and fish and accepted by amtool
  // 0.35.1, which stored the original value.
  it("quotes values holding quotes, backslashes, and newlines", () => {
    expect(matchersFor({ job: "it's" })).toBe(`'job="it'"'"'s"'`);
    expect(matchersFor({ job: 'a "b"' })).toBe(
      String.raw`'job="a '"\\"'"b'"\\"'""'`,
    );
    expect(matchersFor({ path: String.raw`C:\tmp` })).toBe(
      String.raw`'path="C:'"\\"''"\\"'tmp"'`,
    );
    expect(matchersFor({ job: "a\nb" })).toBe(String.raw`'job="a'"\\"'nb"'`);
  });

  it("quotes label names that are not plain identifiers", () => {
    expect(matchersFor({ "service.name": "hub" })).toBe(
      `'"service.name"="hub"'`,
    );
  });

  it("leaves out empty labels, which Alertmanager treats as absent", () => {
    expect(matchersFor({ alertname: "DiskFull", pod: "" })).toBe(
      `'alertname="DiskFull"'`,
    );
    expect(silenceCommand({ id: "alert_1", labels: { pod: "" } })).toBeNull();
  });

  it("offers no command for a label holding a control character", () => {
    for (const value of ["a\u{1B}[201~b", "a\rb", "a\u{0}b", "a\u{9B}b"]) {
      expect(silenceCommand({ id: "alert_1", labels: { value } })).toBeNull();
    }
  });

  it("supports custom silence durations", () => {
    const command = silenceCommand(
      { id: "alert_1", labels: { alertname: "DiskFull" } },
      "8h",
    );
    expect(command).toContain("--duration=8h --author=operator");
  });
});

describe("alertInspectCommand and alertsListCommand", () => {
  it("builds a quoted toolkit alerts show command", () => {
    expect(alertInspectCommand("alert_1")).toBe(
      "toolkit alerts show 'alert_1' --json",
    );
  });

  it("builds a toolkit alerts list command matching active filters", () => {
    expect(alertsListCommand("ops", alertsSearch({}))).toBe(
      "toolkit alerts list --scope ops --suppression none --json",
    );
    expect(
      alertsListCommand(
        "ops",
        alertsSearch({
          state: "resolved",
          severity: "critical",
          suppression: "all",
          q: "disk full",
        }),
      ),
    ).toBe(
      "toolkit alerts list --scope ops --state resolved --severity critical --search 'disk full' --json",
    );
    expect(
      alertsListCommand(
        "house",
        alertsSearch({
          suppression: "silenced",
          q: "litter's",
        }),
      ),
    ).toBe(
      `toolkit alerts list --scope house --suppression silenced --search 'litter'"'"'s' --json`,
    );
  });
});
