import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CliRecoveryCommand, deliveryCli } from "./copyable.tsx";

describe("CliRecoveryCommand", () => {
  it("renders a read-only command strip with a CopyButton", () => {
    const command = deliveryCli.approve("dep-123", true);
    const html = renderToStaticMarkup(
      <CliRecoveryCommand
        heading="Approve via CLI"
        label="Copy approval command"
        command={command}
      />,
    );
    expect(html).toContain("Approve via CLI");
    expect(html).toContain(
      "toolkit deploy approve dep-123 --override --reason",
    );
    expect(html).toContain('aria-label="Copy approval command"');
    expect(html).not.toContain('type="submit"');
  });

  it("formats recovery and approval commands consistently", () => {
    expect(deliveryCli.approve("dep-1")).toBe(
      'toolkit deploy approve dep-1 --reason "Reviewed release"',
    );
    expect(deliveryCli.approvePlan("dep-2")).toBe(
      'toolkit deploy approve-plan dep-2 --reason "Reviewed saved plan"',
    );
    expect(deliveryCli.recover("dep-3", 7)).toContain(
      "toolkit deploy recover dep-3 --expected-generation 7",
    );
    expect(deliveryCli.platformRecover("dep-4", 2)).toContain(
      "toolkit deploy platform recover dep-4 --machine --expected-generation 2",
    );
    expect(deliveryCli.contentRecover("sites", "dep-5", 3)).toContain(
      "toolkit deploy sites recover dep-5 --machine --expected-generation 3",
    );
    expect(deliveryCli.recoveryIntent("intent-9")).toBe(
      "toolkit deploy recovery intent-9",
    );
  });
});
