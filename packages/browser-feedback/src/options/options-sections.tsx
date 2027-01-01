import type { CustomRouteRule, ExtensionSettings } from "#domain/schemas.ts";
import { FIRST_PARTY_HOST_PATTERNS } from "#domain/site-routing.ts";

export type StatusBanner = {
  readonly tone: "ok" | "err";
  readonly text: string;
};

export function TrackerDefaultsForm({
  settings,
  status,
  onChange,
  onSave,
  onTest,
  onReset,
}: {
  readonly settings: ExtensionSettings;
  readonly status: StatusBanner | null;
  readonly onChange: (next: ExtensionSettings) => void;
  readonly onSave: () => void;
  readonly onTest: () => void;
  readonly onReset: () => void;
}): React.JSX.Element {
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <h2>Tracker Connection &amp; Defaults</h2>
      <div className="field-grid">
        <div className="field full">
          <label htmlFor="bf-tracker-url">Tracker URL</label>
          <input
            id="bf-tracker-url"
            type="url"
            required
            value={settings.trackerUrl}
            onChange={(event) => {
              onChange({ ...settings, trackerUrl: event.target.value });
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="bf-actor-key">Actor key</label>
          <input
            id="bf-actor-key"
            type="text"
            required
            value={settings.actorKey}
            onChange={(event) => {
              onChange({ ...settings, actorKey: event.target.value });
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="bf-actor-name">Actor display name</label>
          <input
            id="bf-actor-name"
            type="text"
            required
            value={settings.actorName}
            onChange={(event) => {
              onChange({ ...settings, actorName: event.target.value });
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="bf-team-key">Team key</label>
          <input
            id="bf-team-key"
            type="text"
            required
            value={settings.teamKey}
            onChange={(event) => {
              onChange({
                ...settings,
                teamKey: event.target.value.toUpperCase(),
              });
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="bf-default-label">Default label</label>
          <input
            id="bf-default-label"
            type="text"
            value={settings.defaultLabel}
            onChange={(event) => {
              onChange({ ...settings, defaultLabel: event.target.value });
            }}
          />
        </div>
      </div>

      <div className="row">
        <button type="submit" className="btn btn-primary">
          Save settings
        </button>
        <button type="button" className="btn" onClick={onTest}>
          Test Tracker connection
        </button>
        <button type="button" className="btn" onClick={onReset}>
          Reset defaults
        </button>
      </div>

      {status !== null && (
        <div className="notice" data-tone={status.tone} role="status">
          {status.text}
        </div>
      )}
    </form>
  );
}

export function CustomRoutesSection({
  routes,
  newPattern,
  newProject,
  onPatternChange,
  onProjectChange,
  onAdd,
  onRemove,
}: {
  readonly routes: readonly CustomRouteRule[];
  readonly newPattern: string;
  readonly newProject: string;
  readonly onPatternChange: (value: string) => void;
  readonly onProjectChange: (value: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (pattern: string) => void;
}): React.JSX.Element {
  return (
    <section className="card">
      <h2>Custom Hostname → Project Overrides</h2>
      <p style={{ margin: 0, color: "var(--bf-muted)" }}>
        Overrides take priority over built-in first-party rules. Supports exact
        hosts or wildcard prefixes like <code>*.example.com</code>.
      </p>
      {routes.map((rule) => (
        <div key={rule.pattern} className="route-row">
          <code>{rule.pattern}</code>
          <code>{rule.projectSlug}</code>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onRemove(rule.pattern);
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="route-row">
        <input
          aria-label="Hostname pattern"
          placeholder="staging.ts-mc.net"
          value={newPattern}
          onChange={(event) => {
            onPatternChange(event.target.value);
          }}
        />
        <input
          aria-label="Tracker project slug"
          placeholder="the-storm"
          value={newProject}
          onChange={(event) => {
            onProjectChange(event.target.value);
          }}
        />
        <button type="button" className="btn" onClick={onAdd}>
          Add rule
        </button>
      </div>
    </section>
  );
}

export function PassiveOriginsSection({
  grantedOrigins,
  extraOrigin,
  onExtraOriginChange,
  onGrantOrigin,
}: {
  readonly grantedOrigins: readonly string[];
  readonly extraOrigin: string;
  readonly onExtraOriginChange: (value: string) => void;
  readonly onGrantOrigin: () => void;
}): React.JSX.Element {
  return (
    <section className="card">
      <h2>Passive Console &amp; Network Capture Sites</h2>
      <p style={{ margin: 0, color: "var(--bf-muted)" }}>
        Console and network ring buffers stay active automatically on your
        built-in first-party domains. Add extra development or staging origins
        below on demand.
      </p>
      <div className="host-list">
        {[...new Set([...FIRST_PARTY_HOST_PATTERNS, ...grantedOrigins])].map(
          (origin) => (
            <span key={origin} className="host-chip">
              {origin}
            </span>
          ),
        )}
      </div>
      <div className="row">
        <input
          aria-label="Additional origin URL"
          placeholder="http://localhost:3000"
          value={extraOrigin}
          onChange={(event) => {
            onExtraOriginChange(event.target.value);
          }}
          style={{
            flex: 1,
            padding: "8px 10px",
            border: "1px solid var(--bf-line)",
            borderRadius: "6px",
            background: "var(--bf-bg)",
            color: "var(--bf-ink)",
            font: "inherit",
          }}
        />
        <button type="button" className="btn" onClick={onGrantOrigin}>
          Enable host capture
        </button>
      </div>
    </section>
  );
}
