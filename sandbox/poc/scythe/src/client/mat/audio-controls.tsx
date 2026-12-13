import { Volume2, VolumeX } from "lucide-react";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import "#client/styles/game-settings.css";

const LEVELS = {
  master: "Master",
  music: "Music",
  effects: "Effects",
} as const;
export function AudioControls() {
  const audio = useUiSelector((s) => s.context.audio);
  const Icon = audio.muted ? VolumeX : Volume2;
  return (
    <fieldset className="sound-settings">
      <legend>Sound</legend>
      {(["master", "music", "effects"] as const).map((key) => {
        const percent = Math.round(audio[key] * 100);
        return (
          <label className="sound-level" key={key}>
            <span>{LEVELS[key]}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={percent}
              aria-label={LEVELS[key] + " volume"}
              aria-valuetext={String(percent) + "%"}
              onChange={(event) => {
                uiStore.trigger.setAudio({
                  changes: { [key]: event.target.valueAsNumber / 100 },
                });
              }}
            />
            <span aria-hidden="true">{percent}%</span>
          </label>
        );
      })}
      <button
        type="button"
        aria-pressed={audio.muted}
        className="sound-mute"
        onClick={() => {
          uiStore.trigger.setAudio({ changes: { muted: !audio.muted } });
        }}
      >
        <Icon aria-hidden="true" size={16} /> Mute all
      </button>
    </fieldset>
  );
}
