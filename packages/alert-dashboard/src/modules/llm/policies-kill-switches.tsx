import {
  Banner,
  Button,
  Chip,
  Field,
  Section,
  Select,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState, type ComponentProps } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";

import { llmKillSwitchesQuery, useUpsertKillSwitch } from "./api.ts";
import {
  KillSwitchScopeSchema,
  UpsertKillSwitchRequestSchema,
  type KillSwitch,
  type KillSwitchScope,
} from "./schema.ts";

function defaultTargetForScope(scope: KillSwitchScope): string {
  switch (scope) {
    case "provider":
      return "openai";
    case "global":
      return "all";
    case "model":
    case "virtual_key":
      return "";
  }
}

type FormSubmitEvent = Parameters<
  NonNullable<ComponentProps<"form">["onSubmit"]>
>[0];

const KILL_SWITCH_SCOPE_OPTIONS = KillSwitchScopeSchema.options.map(
  (scope) => ({
    value: scope,
    label: scope.replaceAll("_", " "),
  }),
);

export function KillSwitchesSection(): React.JSX.Element {
  const killSwitchesQuery = useQuery(llmKillSwitchesQuery());
  const upsertKillSwitch = useUpsertKillSwitch();
  const [scope, setScope] = useState<KillSwitchScope>("provider");
  const [target, setTarget] = useState("openai");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const loadedSwitches = Loaded.fromQuery(killSwitchesQuery, ["kill-switches"]);

  async function handleToggleSwitch(item: KillSwitch): Promise<void> {
    setToggleError(null);
    try {
      await upsertKillSwitch.mutateAsync({
        scope: item.scope,
        target: item.target,
        reason: item.reason,
        active: !item.active,
      });
    } catch (error: unknown) {
      setToggleError(
        error instanceof Error
          ? error.message
          : "Failed to toggle kill-switch.",
      );
    }
  }

  async function handleAddSwitch(event: FormSubmitEvent): Promise<void> {
    event.preventDefault();
    setFormError(null);
    const parsed = UpsertKillSwitchRequestSchema.safeParse({
      scope,
      target: scope === "global" ? "all" : target.trim(),
      reason:
        reason.trim() === "" ? "Activated via Hub LLM Console" : reason.trim(),
      active: true,
    });
    if (!parsed.success || parsed.data.target === "") {
      setFormError("Provide a valid scope and target.");
      return;
    }
    try {
      await upsertKillSwitch.mutateAsync(parsed.data);
      setReason("");
    } catch (error: unknown) {
      setFormError(
        error instanceof Error ? error.message : "Failed to save kill-switch.",
      );
    }
  }

  return (
    <Section title="Scoped Kill-Switches">
      <div className="llm-form-box">
        {formError === null ? null : (
          <Banner severity="error" role="alert">
            {formError}
          </Banner>
        )}
        <form
          className="llm-form-grid"
          onSubmit={(event) => {
            void handleAddSwitch(event);
          }}
        >
          <Field label="Scope">
            {(control) => (
              <Select
                id={control.id}
                label="Kill-switch scope"
                value={scope}
                onValueChange={(next) => {
                  const parsed = KillSwitchScopeSchema.safeParse(next);
                  if (parsed.success) {
                    setScope(parsed.data);
                    setTarget(defaultTargetForScope(parsed.data));
                    setFormError(null);
                  }
                }}
                options={KILL_SWITCH_SCOPE_OPTIONS}
                fill
              />
            )}
          </Field>
          <Field label="Target">
            {(control) => (
              <input
                {...control}
                placeholder="provider, model, or key id"
                value={scope === "global" ? "all" : target}
                disabled={scope === "global"}
                onChange={(event) => {
                  setTarget(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Field label="Reason">
            {(control) => (
              <input
                {...control}
                placeholder="Reason for circuit break"
                value={reason}
                onChange={(event) => {
                  setReason(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Button
            type="submit"
            variant="danger"
            disabled={upsertKillSwitch.isPending}
          >
            Activate Switch
          </Button>
        </form>
      </div>

      <LoadingBlock
        values={{ switches: loadedSwitches }}
        fallback={<State kind="loading">Loading kill-switches…</State>}
        renderError={(errors) => (
          <State kind="error">
            {`Unable to load kill-switches: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ switches }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Kill-switches" />
            {toggleError === null ? null : (
              <Banner severity="error" role="alert">
                {toggleError}
              </Banner>
            )}
            {switches.length === 0 ? (
              <State kind="empty">No kill-switches configured.</State>
            ) : (
              <div className="llm-table-scroll">
                <table className="ui-table" aria-label="Kill-switches matrix">
                  <thead>
                    <tr>
                      <th scope="col">Scope</th>
                      <th scope="col">Target</th>
                      <th scope="col">Reason</th>
                      <th scope="col">State</th>
                      <th scope="col">Updated</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {switches.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <Chip>{item.scope}</Chip>
                        </td>
                        <th scope="row" className="ui-mono">
                          {item.target}
                        </th>
                        <td data-wrap>{item.reason || "—"}</td>
                        <td>
                          <Chip severity={item.active ? "error" : "ok"}>
                            {item.active ? "ACTIVE" : "Inactive"}
                          </Chip>
                        </td>
                        <td className="llm-num">{age(item.updated_at)}</td>
                        <td>
                          <Button
                            variant={item.active ? "default" : "danger"}
                            disabled={upsertKillSwitch.isPending}
                            aria-label={`${item.active ? "Deactivate" : "Activate"} ${item.scope} kill-switch ${item.target}`}
                            onClick={() => {
                              void handleToggleSwitch(item);
                            }}
                          >
                            {item.active ? "Deactivate" : "Activate"}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
