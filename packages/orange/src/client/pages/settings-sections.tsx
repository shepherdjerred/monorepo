import { Link } from "@tanstack/react-router";
import { XMirrorPreferenceSchema } from "@shepherdjerred/orange/shared/categories.ts";
import {
  ArchiveProviderSchema,
  ChronoFilterSchema,
  type AccountPreferences,
  type ThemePreference,
  type ViewerSessionInfo,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { resolveEffectiveScheme } from "@shepherdjerred/orange/client/lib/theme.ts";

type ViewerAccount = NonNullable<ViewerState["account"]>;

export function AppearanceSection(props: {
  readonly theme: ThemePreference;
  readonly onSelectTheme: (next: ThemePreference) => void;
}) {
  const currentSystemLabel = resolveEffectiveScheme("system");
  const options = [
    {
      value: "system",
      label: `System (Currently ${currentSystemLabel})`,
    },
    { value: "light", label: "Light (Classic HN)" },
    { value: "dark", label: "Dark" },
  ] as const;

  return (
    <section className="hn-section-card">
      <h2>Appearance</h2>
      <div className="hn-field">
        <label>Color scheme</label>
        <div
          className="hn-filter-pills"
          role="radiogroup"
          aria-label="Color scheme"
        >
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={props.theme === opt.value}
              className={
                props.theme === opt.value ? "hn-pill is-active" : "hn-pill"
              }
              onClick={() => {
                props.onSelectTheme(opt.value);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="hn-format-hint">
          Active stored override: <code>{props.theme}</code>. Syncs across tabs
          automatically.
        </span>
      </div>
    </section>
  );
}

export function ReadingPrefsSection(props: {
  readonly prefs: AccountPreferences;
  readonly onUpdatePrefs: (patch: Partial<AccountPreferences>) => void;
}) {
  const { prefs, onUpdatePrefs } = props;

  return (
    <section className="hn-section-card">
      <h2>Reading &amp; Feed Preferences</h2>
      <div className="hn-form">
        <div className="hn-field">
          <label htmlFor="pref-default-home">Default home view</label>
          <select
            id="pref-default-home"
            value={prefs.defaultHome}
            onChange={(e) => {
              onUpdatePrefs({
                defaultHome: e.target.value === "chrono" ? "chrono" : "top",
              });
            }}
          >
            <option value="top">Classic HN Top Stories (/top)</option>
            <option value="chrono">
              hckrnews Chronological Peak-Rank (/chrono)
            </option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-chrono-filter">
            Default chronological peak-rank filter
          </label>
          <select
            id="pref-chrono-filter"
            value={prefs.chronoFilter}
            onChange={(e) => {
              onUpdatePrefs({
                chronoFilter: ChronoFilterSchema.parse(e.target.value),
              });
            }}
          >
            <option value="top10">Top 10</option>
            <option value="top20">Top 20</option>
            <option value="top50pct">Top 50% (Top 15)</option>
            <option value="homepage">Homepage (Top 30)</option>
            <option value="all">All tracked stories</option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-archive">Archive link provider</label>
          <select
            id="pref-archive"
            value={prefs.archiveProvider}
            onChange={(e) => {
              onUpdatePrefs({
                archiveProvider: ArchiveProviderSchema.parse(e.target.value),
              });
            }}
          >
            <option value="archive-today">archive.today</option>
            <option value="wayback">Wayback Machine (web.archive.org)</option>
            <option value="none">Hide archive links</option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-x-links">Open X / Twitter links on</label>
          <select
            id="pref-x-links"
            value={prefs.xMirrorPreference}
            onChange={(e) => {
              onUpdatePrefs({
                xMirrorPreference: XMirrorPreferenceSchema.parse(
                  e.target.value,
                ),
              });
            }}
          >
            <option value="original">x.com</option>
            <option value="xcancel">xcancel.com (no account needed)</option>
            <option value="fxtwitter">fxtwitter.com</option>
          </select>
        </div>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12.5px",
          }}
        >
          <input
            type="checkbox"
            checked={prefs.openExternalInNewTab}
            onChange={(e) => {
              onUpdatePrefs({ openExternalInNewTab: e.target.checked });
            }}
          />
          Open external article links in a new tab
        </label>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12.5px",
          }}
        >
          <input
            type="checkbox"
            checked={prefs.dimMutedSubmissions}
            onChange={(e) => {
              onUpdatePrefs({ dimMutedSubmissions: e.target.checked });
            }}
          />
          Filter out stories submitted by muted users
        </label>
      </div>
    </section>
  );
}

export function AccountSection(props: {
  readonly account: ViewerAccount;
  readonly syncPending: boolean;
  readonly logoutPending: boolean;
  readonly onSync: () => void;
  readonly onLogout: () => void;
}) {
  const { account } = props;

  return (
    <section className="hn-section-card">
      <h2>Hacker News Account ({account.hnUsername})</h2>
      <p style={{ fontSize: "12.5px", margin: "0 0 10px" }}>
        HN write session status:{" "}
        <strong>
          {account.hnSessionValid
            ? "Connected"
            : "Expired — sign in again to re-enable upvotes/replies"}
        </strong>
        {account.hnSyncedAt !== null && (
          <> · Last synced {account.hnSyncedAt}</>
        )}
      </p>
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="hn-btn"
          disabled={props.syncPending}
          onClick={props.onSync}
        >
          {props.syncPending ? "Syncing…" : "Sync upvotes & favorites from HN"}
        </button>
        <Link to="/login" className="hn-btn">
          Refresh HN session
        </Link>
        <button
          type="button"
          className="hn-btn hn-btn-danger"
          disabled={props.logoutPending}
          onClick={props.onLogout}
        >
          Sign out
        </button>
      </div>
    </section>
  );
}

export function SessionsList(props: {
  readonly sessions: readonly ViewerSessionInfo[];
  readonly onRevoke: (sessionId: string) => void;
}) {
  return (
    <ul className="hn-story-list">
      {props.sessions.map((s) => (
        <li
          key={s.id}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            padding: "5px 2px",
            borderBottom: "1px solid var(--hn-border)",
            fontSize: "12px",
          }}
        >
          <div>
            <strong>{s.current ? "This device" : "Other device"}</strong>
            {s.userAgent !== null && (
              <div style={{ color: "var(--hn-ink-meta)" }}>
                {s.userAgent.slice(0, 90)}
              </div>
            )}
          </div>
          {!s.current && (
            <button
              type="button"
              className="hn-btn"
              onClick={() => {
                props.onRevoke(s.id);
              }}
            >
              Revoke
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
