import type { ReactNode } from "react";
import { z } from "zod";
import { SHORTCUT_GROUPS } from "#ui/shortcuts-modal.tsx";
import type { Preferences } from "./preferences.ts";

const ThemeSchema = z.enum(["system", "light", "dark"]);

export function WorkspaceSettings(props: {
  preferences: Preferences;
  onPreferences: (preferences: Preferences) => void;
  connection: ReactNode;
}) {
  const shortcuts = SHORTCUT_GROUPS.flatMap((group) => group.items);
  return (
    <div className="settings-page">
      <section className="settings-card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading">Appearance and sound</h2>
        <div className="settings-row">
          <div className="settings-row-info">
            <label htmlFor="settings-theme">Theme</label>
            <p className="hint">Choose light, dark, or match your system.</p>
          </div>
          <select
            id="settings-theme"
            name="theme"
            className="settings-select"
            value={props.preferences.theme}
            onChange={(event) => {
              const theme = ThemeSchema.parse(event.target.value);
              props.onPreferences({ ...props.preferences, theme });
            }}
          >
            <option value="system">Use device setting</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
        <div className="settings-row">
          <div className="settings-row-info">
            <label htmlFor="settings-sound">Action sounds</label>
            <p className="hint">
              Play subtle audio cues when completing or adding tasks.
            </p>
          </div>
          <label className="settings-checkbox">
            <input
              id="settings-sound"
              type="checkbox"
              checked={props.preferences.sound}
              onChange={(event) => {
                props.onPreferences({
                  ...props.preferences,
                  sound: event.target.checked,
                });
              }}
            />
            <span>Enabled</span>
          </label>
        </div>
      </section>

      <div className="settings-card">{props.connection}</div>

      <section className="settings-card" aria-labelledby="shortcuts-heading">
        <h2 id="shortcuts-heading">Keyboard shortcuts</h2>
        <dl className="shortcut-list">
          {shortcuts.map((item) => (
            <div key={item.label} className="shortcut-row">
              <dd>{item.label}</dd>
              <dt>
                {item.keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </dt>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
