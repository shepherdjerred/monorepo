import { useId, type ReactNode } from "react";
import { Select } from "@shepherdjerred/storm-theme/react";
import type { SettingValue } from "#account/contract.ts";
import type { SettingDefinition } from "#account/server/catalog.ts";
import type { Settings } from "#account/web/trpc.ts";

type ControlProps = {
  readonly setting: SettingDefinition;
  readonly describedBy: string;
  readonly value: SettingValue;
};

/** A label and its control. The row places the two. */
function SettingControl({ setting, describedBy, value }: ControlProps) {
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
            disabled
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
          disabled
          onChange={() => {
            // Nothing can be changed here yet.
          }}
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
            value={String(value)}
            disabled
            aria-describedby={describedBy}
          />
        </>
      );
  }
}

export type SettingRowProps = {
  readonly setting: SettingDefinition;
  readonly current: Settings["settings"][string] | undefined;
  readonly value: SettingValue;
  /** What is happening to the setting, under its description. */
  readonly status?: ReactNode;
};

export function SettingRow({
  setting,
  current,
  value,
  status,
}: SettingRowProps) {
  const description = useId();
  const available = current?.status === "available";
  return (
    <div className="accountSetting">
      {available ? (
        <SettingControl
          setting={setting}
          describedBy={description}
          value={value}
        />
      ) : (
        <p className="accountSettingName">{setting.label}</p>
      )}
      <div className="accountSettingText">
        <p id={description}>{setting.description}</p>
        {available ? null : (
          <p className="accountStatus">
            {current?.reason ?? "You can't change this right now."}
          </p>
        )}
        {status}
      </div>
    </div>
  );
}
