import { CopyButton, Section } from "@shepherdjerred/console-ui";
import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

import type { AlertDetail } from "#shared/schema";
import { silenceCommand } from "./silence-command.ts";

/** Hub reads Alertmanager and never writes to it, so silencing is a command. */
export function SilencePanel({
  alert,
}: {
  readonly alert: Pick<AlertDetail, "id" | "labels">;
}): React.JSX.Element {
  const command = silenceCommand(alert);
  return (
    <Section
      title="Silence"
      actions={
        command === null ? undefined : (
          <CopyButton
            text={command}
            label="Copy silence command"
            variant="text"
          />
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
            Run this in bash, zsh, or fish. It silences this alert for two
            hours, and any other alert that has all of these labels.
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
