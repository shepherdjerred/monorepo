import { Combobox, Select } from "@shepherdjerred/console-ui";

import type { AliasTarget } from "./alias-form.ts";
import {
  PROVIDER_OPTIONS,
  typedOption,
  useModelOptions,
} from "./model-options.ts";

/** A provider and one of its models. */
export function TargetPicker({
  label,
  target,
  onChange,
}: {
  /** Names both controls, e.g. "Fallback 2". */
  readonly label: string;
  readonly target: AliasTarget;
  readonly onChange: (target: AliasTarget) => void;
}): React.JSX.Element {
  const models = useModelOptions({
    provider: target.provider,
    kept: [target.model],
  });
  return (
    <div className="llm-target">
      <Select
        label={`${label}: provider`}
        value={target.provider}
        onValueChange={(provider) => {
          onChange({ provider, model: "" });
        }}
        options={PROVIDER_OPTIONS}
        placeholder={target.provider === "" ? "Provider" : target.provider}
        fill
      />
      <Combobox
        label={`${label}: model`}
        options={models}
        value={target.model === "" ? null : target.model}
        onValueChange={(model: string | null) => {
          onChange({ ...target, model: model ?? "" });
        }}
        placeholder="Model"
        onCreate={typedOption}
        createLabel={(query) => `Use “${query}”`}
      />
    </div>
  );
}
