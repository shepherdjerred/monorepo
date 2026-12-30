import { CopyButton, Section, Tabs } from "@shepherdjerred/console-ui";
import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useState } from "react";

import type { AlertDetail } from "#shared/schema";
import { silenceCommand } from "./silence-command.ts";

const SILENCE_DURATIONS = ["1h", "2h", "4h", "8h", "24h"] as const;
type SilenceDuration = (typeof SILENCE_DURATIONS)[number];

const DURATION_LABEL: Readonly<Record<SilenceDuration, string>> = {
  "1h": "1 hour",
  "2h": "2 hours",
  "4h": "4 hours",
  "8h": "8 hours",
  "24h": "24 hours",
};

/** Hub reads Alertmanager and never writes to it, so silencing is a command. */
export function SilencePanel({
  alert,
}: {
  readonly alert: Pick<AlertDetail, "id" | "labels">;
}): React.JSX.Element {
  const [duration, setDuration] = useState<SilenceDuration>("2h");
  const command = silenceCommand(alert, duration);
  return (
    <Section
      title="Silence"
      actions={
        command === null ? undefined : (
          <div className="silence-actions">
            <Tabs
              label="Silence duration"
              value={duration}
              onChange={setDuration}
              options={SILENCE_DURATIONS.map((value) => ({
                value,
                label: value,
              }))}
            />
            <CopyButton
              text={command}
              label="Copy silence command"
              variant="text"
            />
          </div>
        )
      }
    >
      {command === null ? (
        <p className="ledger-note">
          No command is offered because this alert&apos;s labels cannot be
          pasted into a shell safely. Silence it from{" "}
          <a className="ledger-note-link" href={TOOL_HOSTS.alertmanager}>
            Alertmanager
          </a>
          .
        </p>
      ) : (
        <>
          <p className="ledger-note">
            Run this in bash, zsh, or fish. It silences this alert for{" "}
            {DURATION_LABEL[duration]}, and any other alert that has all of
            these labels.
          </p>
          <pre
            className="silence-command"
            role="region"
            aria-label="Silence command"
            tabIndex={0}
          >
            <code>{command}</code>
          </pre>
        </>
      )}
    </Section>
  );
}
