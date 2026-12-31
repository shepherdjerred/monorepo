import { useId, useState } from "react";
import type { SettingValue } from "#account/contract.ts";
import type { SettingDefinition } from "#account/server/catalog.ts";
import type { Settings } from "#account/web/trpc.ts";

type Latest = Settings["changes"][string] | undefined;
type Current = Settings["settings"][string] | undefined;

function state(latest: Latest): "applied" | "pending" | "rejected" {
  if (latest === undefined) return "applied";
  return latest.result?.status ?? "pending";
}

export function statusText(latest: Latest): string {
  if (latest?.result?.status === "rejected")
    return `Rejected: ${latest.result.reason}`;
  return state(latest) === "pending" ? "Pending in Minecraft" : "Applied";
}

type ControlProps = {
  setting: SettingDefinition;
  id: string;
  description: string;
  value: SettingValue;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
};

function SettingControl({
  setting,
  id,
  description,
  value,
  disabled,
  onChange,
}: ControlProps) {
  const [invalid, setInvalid] = useState(false);
  const errorId = `${id}-error`;
  const common = { id, disabled, "aria-describedby": description };
  switch (setting.type) {
    case "bool":
      return (
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(event) => {
            onChange(event.currentTarget.checked);
          }}
        />
      );
    case "enum":
      return (
        <select
          {...common}
          value={String(value)}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        >
          {setting.values.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case "int":
      return (
        <>
          <input
            {...common}
            type="number"
            required
            min={setting.min}
            max={setting.max}
            step={1}
            aria-describedby={
              invalid ? `${description} ${errorId}` : description
            }
            aria-invalid={invalid}
            value={String(value)}
            onInvalid={() => {
              setInvalid(true);
            }}
            onChange={(event) => {
              onChange(event.currentTarget.value);
              if (event.currentTarget.validity.valid) setInvalid(false);
            }}
          />
          {invalid && (
            <p className="error" id={errorId}>
              Enter a whole number from {setting.min} to {setting.max}.
            </p>
          )}
        </>
      );
  }
}

type RowProps = {
  setting: SettingDefinition;
  current: Current;
  latest: Latest;
  saving: boolean;
  error: string | null;
  save: (value: SettingValue) => Promise<boolean>;
};

function savedValue(
  latest: Latest,
  current: Current,
  setting: SettingDefinition,
): SettingValue {
  if (latest?.result === null) return latest.value;
  return current?.status === "available" ? current.value : setting.default;
}

export function SettingRow({
  setting,
  current,
  latest,
  saving,
  error,
  save,
}: RowProps) {
  const control = useId();
  const [draft, setDraft] = useState<string | boolean>();
  const available = current?.status === "available";
  const submitted = savedValue(latest, current, setting);
  const value = draft ?? submitted;
  const reason =
    current?.status === "unavailable"
      ? current.reason
      : "This setting is unavailable in Minecraft.";
  const description = `${control}-description`;

  async function submit() {
    if (!available || saving || draft === undefined) return;
    const next = setting.type === "int" ? Number(value) : value;
    if (await save(next)) setDraft(undefined);
  }

  return (
    <form
      className="setting-row"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="setting-info">
        {available ? (
          <label htmlFor={control}>{setting.label}</label>
        ) : (
          <p className="setting-name">{setting.label}</p>
        )}
        <p id={description}>{setting.description}</p>
        {!available && <p className="status">{reason}</p>}
        {(available || latest !== undefined) && (
          <p className="status" data-state={state(latest)}>
            {statusText(latest)}
          </p>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      {available && (
        <div className="setting-actions">
          <SettingControl
            setting={setting}
            id={control}
            description={description}
            value={value}
            disabled={saving}
            onChange={setDraft}
          />
          <button
            type="submit"
            aria-label={`Save ${setting.label}`}
            disabled={
              saving ||
              draft === undefined ||
              String(value) === String(submitted)
            }
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </form>
  );
}
