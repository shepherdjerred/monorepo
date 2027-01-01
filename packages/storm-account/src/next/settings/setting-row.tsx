import { useCallback, useId, useState, type ReactNode } from "react";
import { Select } from "@shepherdjerred/storm-theme/react";
import type { SettingValue } from "#account/contract.ts";
import type { SettingDefinition } from "#account/server/catalog.ts";
import type { RowState } from "./use-save.ts";

type ControlProps = {
  readonly setting: SettingDefinition;
  readonly describedBy: string;
  readonly value: SettingValue;
  readonly onChange: (value: SettingValue) => void;
};

/** A label and its control. The row places the two. */
function SettingControl({
  setting,
  describedBy,
  value,
  onChange,
}: ControlProps) {
  const id = useId();
  switch (setting.type) {
    case "bool":
      return (
        <>
          <label htmlFor={id}>{setting.label}</label>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            onChange={(event) => {
              onChange(event.currentTarget.checked);
            }}
            aria-describedby={describedBy}
          />
        </>
      );
    case "enum":
      return (
        <Select
          label={setting.label}
          describedBy={describedBy}
          value={String(value)}
          options={setting.values.map(({ id: option, label }) => ({
            value: option,
            label,
          }))}
          onChange={onChange}
        />
      );
    case "int":
      return (
        <>
          <label htmlFor={id}>{setting.label}</label>
          <input
            id={id}
            type="number"
            min={setting.min}
            max={setting.max}
            required
            value={Number.isNaN(value) ? "" : String(value)}
            onChange={(event) => {
              onChange(event.currentTarget.valueAsNumber);
            }}
            aria-describedby={describedBy}
          />
        </>
      );
  }
}

const NEXT_JOIN_AFTER_MS = 10_000;

/**
 * Minecraft answers within seconds if it can. The server doesn't say why it
 * hasn't, and the usual reason is that the player is offline.
 */
function WaitingStatus() {
  const [late, setLate] = useState(false);
  // Counts from when the text appears until it goes away.
  const startWaiting = useCallback(() => {
    const timer = setTimeout(() => {
      setLate(true);
    }, NEXT_JOIN_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <span ref={startWaiting}>
      {late
        ? "Waiting for Minecraft. If you're offline, this applies when you next join."
        : "Waiting for Minecraft"}
    </span>
  );
}

function statusText(state: RowState): ReactNode {
  switch (state.kind) {
    case "idle":
      return null;
    case "unsaved":
      return "Not saved yet";
    case "waiting":
      return <WaitingStatus key={state.id} />;
    case "saved":
      return "Saved";
    case "refused":
      return `Not changed. ${state.reason}`;
  }
}

export type SettingRowProps = {
  readonly setting: SettingDefinition;
  /** Why the setting can't be changed, or null if it can. */
  readonly unavailable: string | null;
  readonly value: SettingValue;
  readonly state: RowState;
  readonly onChange: (value: SettingValue) => void;
};

export function SettingRow({
  setting,
  unavailable,
  value,
  state,
  onChange,
}: SettingRowProps) {
  const id = useId();
  const status = unavailable ?? statusText(state);
  return (
    <div className="accountSetting" data-state={state.kind}>
      {unavailable === null ? (
        <SettingControl
          setting={setting}
          describedBy={`${id}-text ${id}-status`}
          value={value}
          onChange={onChange}
        />
      ) : (
        <p className="accountSettingName">{setting.label}</p>
      )}
      <div className="accountSettingText">
        <p id={`${id}-text`}>{setting.description}</p>
        <p id={`${id}-status`} className="accountStatus">
          {status}
        </p>
      </div>
    </div>
  );
}
