import { resolveTheme } from "@shepherdjerred/storm-theme";
import { Select } from "@shepherdjerred/storm-theme/react";
import { useState, type ReactNode } from "react";
import type {
  ControlsSettings,
  LiveMapEngine,
  RenderSettings,
} from "#src/engine/livemap-contract.ts";
import { DockPanel } from "#src/next/panels.tsx";
import {
  getStormThemeCatalog,
  useStormTheme,
  type StormAppearance,
} from "#src/theme/storm-theme-bridge.ts";

type Choice<Value> = { readonly value: Value; readonly label: string };

const APPEARANCES: readonly Choice<StormAppearance>[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];
const SUNLIGHT: readonly Choice<number>[] = [
  { value: 1, label: "Day" },
  { value: 0.6, label: "Dusk" },
  { value: 0.2, label: "Night" },
];
const QUALITY: readonly Choice<number>[] = [
  { value: 0.5, label: "Fast" },
  { value: 1, label: "Balanced" },
  { value: 2, label: "Crisp" },
];

function Choices<Value extends string | number>({
  label,
  value,
  choices,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly choices: readonly Choice<Value>[];
  readonly onChange: (value: Value) => void;
}): React.JSX.Element {
  return (
    <div className="lmChoices" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          className="lmChoice"
          aria-pressed={choice.value === value}
          onClick={() => {
            onChange(choice.value);
          }}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

function Slider({
  label,
  value,
  text,
  range: [min, max, step],
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly range: readonly [min: number, max: number, step: number];
  readonly onChange: (value: number) => void;
}): React.JSX.Element {
  return (
    <div className="lmSlider">
      <div className="lmSliderText" aria-hidden="true">
        <span>{label}</span>
        <span>{text}</span>
      </div>
      <input
        type="range"
        className="lmRange"
        aria-label={label}
        aria-valuetext={text}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      />
    </div>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <label className="lmCheck">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      {children}
    </label>
  );
}

function Look(): React.JSX.Element {
  const { state, setPreferences } = useStormTheme();
  const themes = getStormThemeCatalog();
  const [today] = useState(() => resolveTheme("auto", true, new Date()));
  const swatch = (id: string) => (
    <span
      className="lmSwatch"
      style={{
        backgroundColor: themes.find((theme) => theme.id === id)?.palettes[
          state.mode
        ].accent,
      }}
    />
  );
  return (
    <>
      <h3 className="lmDisplayHeading">Look</h3>
      <Choices
        label="Colour mode"
        value={state.appearance}
        choices={APPEARANCES}
        onChange={(appearance) => {
          setPreferences({ appearance });
        }}
      />
      <Select
        label="Season"
        hideLabel
        width="100%"
        value={state.themeChoice}
        options={[
          {
            value: "auto",
            label: "Follow calendar",
            detail: `${themes.find(({ id }) => id === today)?.name ?? "Classic"} now`,
            icon: swatch(today),
          },
          ...themes.map(({ id, name }) => ({
            value: id,
            label: name,
            icon: swatch(id),
          })),
        ]}
        onChange={(themeChoice) => {
          setPreferences({ themeChoice });
        }}
      />
      <p className="lmText" role="status">
        {state.syncStatus}
      </p>
    </>
  );
}

/** How the site and the map look, and how the map is moved around. */
export function DisplayPanel({
  engine,
  renderSettings,
  controlsSettings,
  canFly,
  onReset,
}: {
  readonly engine: LiveMapEngine;
  readonly renderSettings: RenderSettings;
  readonly controlsSettings: ControlsSettings;
  /** Mouse speed and direction only change flying. */
  readonly canFly: boolean;
  readonly onReset: () => void;
}): React.JSX.Element {
  const { hiresDistance, lowresDistance } = renderSettings;
  return (
    <DockPanel title="Display">
      <div className="lmPanelBody lmDisplay">
        <Look />

        <h3 className="lmDisplayHeading">Sunlight</h3>
        <Choices
          label="Sunlight"
          value={renderSettings.sunlight}
          choices={SUNLIGHT}
          onChange={engine.setSunlight}
        />
        <Slider
          label="Strength"
          value={Math.round(renderSettings.sunlight * 100)}
          text={`${String(Math.round(renderSettings.sunlight * 100))}%`}
          range={[15, 100, 1]}
          onChange={(percent) => {
            engine.setSunlight(percent / 100);
          }}
        />

        <h3 className="lmDisplayHeading">Detail</h3>
        <Choices
          label="Detail"
          value={renderSettings.superSampling}
          choices={QUALITY}
          onChange={engine.setSuperSampling}
        />
        <Slider
          label="Sharp terrain"
          value={hiresDistance}
          text={`${String(Math.round(hiresDistance))} blocks`}
          range={[50, 500, 10]}
          onChange={(blocks) => {
            engine.setViewDistances(blocks, lowresDistance);
          }}
        />
        <Slider
          label="Distant terrain"
          value={lowresDistance}
          text={`${String(Math.round(lowresDistance))} blocks`}
          range={[500, 5000, 100]}
          onChange={(blocks) => {
            engine.setViewDistances(hiresDistance, blocks);
          }}
        />
        <Check
          checked={renderSettings.chunkBorders}
          onChange={engine.setChunkBorders}
        >
          Chunk borders
        </Check>
        <Check
          checked={renderSettings.pauseTileLoading}
          onChange={engine.setPauseTileLoading}
        >
          Pause loading while moving
        </Check>

        <h3 className="lmDisplayHeading">Controls</h3>
        {canFly ? (
          <>
            <Slider
              label="Fly mouse speed"
              value={controlsSettings.mouseSensitivity}
              text={`${controlsSettings.mouseSensitivity.toFixed(1)}×`}
              range={[0.5, 2.5, 0.1]}
              onChange={(mouseSensitivity) => {
                engine.setControlsSettings({ mouseSensitivity });
              }}
            />
            <Check
              checked={controlsSettings.invertMouse}
              onChange={(invertMouse) => {
                engine.setControlsSettings({ invertMouse });
              }}
            >
              Invert mouse when flying
            </Check>
          </>
        ) : null}
        <Check
          checked={controlsSettings.screenshotToClipboard}
          onChange={(screenshotToClipboard) => {
            engine.setControlsSettings({ screenshotToClipboard });
          }}
        >
          Copy pictures to clipboard
        </Check>
        <button type="button" className="lmButton" onClick={onReset}>
          Reset map settings
        </button>
      </div>
    </DockPanel>
  );
}
