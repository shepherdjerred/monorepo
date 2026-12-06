import { Switch } from "@base-ui/react/switch";
import { Copy, RotateCcw } from "lucide-react";
import type {
  ControlsSettings,
  RenderSettings,
} from "#src/engine/bluemap-contract.ts";
import {
  getStormThemeCatalog,
  type StormAppearance,
  type StormThemeState,
} from "#src/theme/storm-theme-bridge.ts";

export type DisplayPanelProps = {
  readonly themeState: StormThemeState;
  readonly renderSettings: RenderSettings;
  readonly controlsSettings: ControlsSettings;
  readonly onThemeChange: (next: {
    readonly appearance?: StormAppearance;
    readonly themeChoice?: string;
  }) => void;
  readonly onSetSunlight: (strength: number) => void;
  readonly onSetSuperSampling: (scale: number) => void;
  readonly onSetViewDistances: (hires: number, lowres: number) => void;
  readonly onSetChunkBorders: (enabled: boolean) => void;
  readonly onSetPauseTileLoading: (paused: boolean) => void;
  readonly onSetControlsSettings: (next: Partial<ControlsSettings>) => void;
  readonly onResetAllSettings: () => void;
  readonly onCopyServerIp: () => void;
};

const APPEARANCE_OPTIONS: readonly {
  readonly value: StormAppearance;
  readonly label: string;
}[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const SUNLIGHT_PRESETS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 1, label: "Day" },
  { value: 0.6, label: "Dusk" },
  { value: 0.2, label: "Night" },
];

const QUALITY_PRESETS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 0.5, label: "Fast 0.5×" },
  { value: 1, label: "Balanced 1×" },
  { value: 2, label: "Crisp 2×" },
];

export function DisplayPanel({
  themeState,
  renderSettings,
  controlsSettings,
  onThemeChange,
  onSetSunlight,
  onSetSuperSampling,
  onSetViewDistances,
  onSetChunkBorders,
  onSetPauseTileLoading,
  onSetControlsSettings,
  onResetAllSettings,
  onCopyServerIp,
}: DisplayPanelProps): React.JSX.Element {
  const themes = getStormThemeCatalog();
  const sunlightPct = Math.round(renderSettings.sunlight * 100);

  return (
    <>
      <div className="lm-section">
        <h5>Storm Theme Sync</h5>
        <div
          className="lm-seg lm-seg-spaced"
          role="group"
          aria-label="Color mode"
        >
          {APPEARANCE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={themeState.appearance === opt.value ? "is-active" : ""}
              aria-pressed={themeState.appearance === opt.value}
              onClick={() => {
                onThemeChange({ appearance: opt.value });
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <label className="lm-field-label">
          <span>Seasonal palette</span>
          <select
            className="lm-select"
            aria-label="Storm seasonal palette"
            value={themeState.themeChoice}
            onChange={(event) => {
              onThemeChange({ themeChoice: event.target.value });
            }}
          >
            <option value="auto">Follow calendar</option>
            {themes.map((theme) => (
              <option key={theme.id} value={theme.id}>
                {theme.name}
              </option>
            ))}
          </select>
        </label>
        {themeState.syncStatus === "" ? null : (
          <div className="lm-muted-sub lm-sync-status" role="status">
            {themeState.syncStatus}
          </div>
        )}
      </div>

      <div className="lm-section">
        <h5>Time of Day / Sunlight ({sunlightPct}%)</h5>
        <div
          className="lm-seg lm-seg-spaced"
          role="group"
          aria-label="Sunlight presets"
        >
          {SUNLIGHT_PRESETS.map((preset) => {
            const active =
              (preset.value >= 0.85 && renderSettings.sunlight >= 0.85) ||
              (preset.value === 0.6 &&
                renderSettings.sunlight > 0.35 &&
                renderSettings.sunlight < 0.85) ||
              (preset.value <= 0.35 && renderSettings.sunlight <= 0.35);
            return (
              <button
                key={preset.label}
                type="button"
                className={active ? "is-active" : ""}
                aria-pressed={active}
                onClick={() => {
                  onSetSunlight(preset.value);
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <input
          type="range"
          className="lm-range"
          aria-label="Sunlight strength"
          min={15}
          max={100}
          value={sunlightPct}
          onChange={(event) => {
            onSetSunlight(Number(event.target.value) / 100);
          }}
        />
      </div>

      <div className="lm-section">
        <h5>Render Quality</h5>
        <div
          className="lm-seg lm-seg-spaced"
          role="group"
          aria-label="Render resolution scale"
        >
          {QUALITY_PRESETS.map((preset) => {
            const active =
              Math.abs(renderSettings.superSampling - preset.value) < 0.05;
            return (
              <button
                key={preset.label}
                type="button"
                className={active ? "is-active" : ""}
                aria-pressed={active}
                onClick={() => {
                  onSetSuperSampling(preset.value);
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <label className="lm-slider-row">
          <span>
            High-res distance ({Math.round(renderSettings.hiresDistance)}{" "}
            blocks)
          </span>
          <input
            type="range"
            className="lm-range"
            aria-label="High-res view distance"
            min={50}
            max={500}
            step={10}
            value={renderSettings.hiresDistance}
            onChange={(event) => {
              onSetViewDistances(
                Number(event.target.value),
                renderSettings.lowresDistance,
              );
            }}
          />
        </label>

        <label className="lm-slider-row">
          <span>
            Low-res distance ({Math.round(renderSettings.lowresDistance)}{" "}
            blocks)
          </span>
          <input
            type="range"
            className="lm-range"
            aria-label="Low-res view distance"
            min={500}
            max={5000}
            step={100}
            value={renderSettings.lowresDistance}
            onChange={(event) => {
              onSetViewDistances(
                renderSettings.hiresDistance,
                Number(event.target.value),
              );
            }}
          />
        </label>

        <div className="lm-row lm-row-inner">
          <strong>Chunk Borders</strong>
          <Switch.Root
            className="lm-switch"
            checked={renderSettings.chunkBorders}
            aria-label="Show chunk borders"
            onCheckedChange={onSetChunkBorders}
          >
            <Switch.Thumb className="lm-switch-thumb" />
          </Switch.Root>
        </div>

        <div className="lm-row lm-row-inner">
          <strong>Pause Tile Loading</strong>
          <Switch.Root
            className="lm-switch"
            checked={renderSettings.pauseTileLoading}
            aria-label="Pause tile loading"
            onCheckedChange={onSetPauseTileLoading}
          >
            <Switch.Thumb className="lm-switch-thumb" />
          </Switch.Root>
        </div>
      </div>

      <div className="lm-section">
        <h5>Controls &amp; Capture</h5>
        <label className="lm-slider-row">
          <span>
            Mouse sensitivity ({controlsSettings.mouseSensitivity.toFixed(1)}×)
          </span>
          <input
            type="range"
            className="lm-range"
            aria-label="Mouse sensitivity"
            min={0.5}
            max={2.5}
            step={0.1}
            value={controlsSettings.mouseSensitivity}
            onChange={(event) => {
              onSetControlsSettings({
                mouseSensitivity: Number(event.target.value),
              });
            }}
          />
        </label>

        <div className="lm-row lm-row-inner">
          <strong>Invert Mouse</strong>
          <Switch.Root
            className="lm-switch"
            checked={controlsSettings.invertMouse}
            aria-label="Invert mouse"
            onCheckedChange={(checked) => {
              onSetControlsSettings({ invertMouse: checked });
            }}
          >
            <Switch.Thumb className="lm-switch-thumb" />
          </Switch.Root>
        </div>

        <div className="lm-row lm-row-inner">
          <strong>Copy Screenshot to Clipboard</strong>
          <Switch.Root
            className="lm-switch"
            checked={controlsSettings.screenshotToClipboard}
            aria-label="Copy screenshot to clipboard"
            onCheckedChange={(checked) => {
              onSetControlsSettings({ screenshotToClipboard: checked });
            }}
          >
            <Switch.Thumb className="lm-switch-thumb" />
          </Switch.Root>
        </div>

        <div className="lm-row lm-row-inner">
          <div>
            <strong>Server IP: ts-mc.net</strong>
            <div className="lm-muted-sub">Java &amp; Bedrock</div>
          </div>
          <button
            type="button"
            className="lm-mini-btn is-active"
            onClick={onCopyServerIp}
          >
            <Copy size={12} aria-hidden="true" />
            <span>Copy IP</span>
          </button>
        </div>

        <button
          type="button"
          className="lm-mini-btn lm-reset-btn"
          onClick={onResetAllSettings}
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>Reset map settings</span>
        </button>
      </div>

      <div className="lm-credits">
        <strong>The Storm LiveMap</strong> ·{" "}
        <a
          href="https://docs.ts-mc.net/survival/livemap/"
          target="_blank"
          rel="noopener noreferrer"
        >
          LiveMap Guide
        </a>
        <br />
        3D renderer Powered by{" "}
        <a
          href="https://bluemap.bluecolored.de/"
          target="_blank"
          rel="noopener noreferrer"
        >
          BlueMap 5.29
        </a>
        .
      </div>
    </>
  );
}
