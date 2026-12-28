import { Link } from "@tanstack/react-router";
import { XMirrorPreferenceSchema } from "@shepherdjerred/orange/shared/categories.ts";
import {
  ArchiveProviderSchema,
  ChronoFilterSchema,
  ColorModeSchema,
  PaletteSchema,
  type AccountPreferences,
  type ViewerSessionInfo,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { formatExactUnix } from "@shepherdjerred/orange/client/lib/time.ts";
import type { Appearance } from "@shepherdjerred/orange/client/lib/appearance.ts";

type ViewerAccount = NonNullable<ViewerState["account"]>;

export function AppearanceSection(props: {
  readonly appearance: Appearance;
  readonly onChange: (patch: Partial<Appearance>) => void;
}) {
  const { appearance, onChange } = props;
  return (
    <section className="hn-block">
      <h2>Appearance</h2>
      <div className="hn-form">
        <div className="hn-field">
          <label htmlFor="pref-palette">Theme</label>
          <select
            id="pref-palette"
            value={appearance.palette}
            onChange={(e) => {
              onChange({ palette: PaletteSchema.parse(e.target.value) });
            }}
          >
            <option value="classic">Classic</option>
            <option value="catppuccin">Catppuccin</option>
          </select>
        </div>
        <div className="hn-field">
          <label htmlFor="pref-color-mode">Light or dark</label>
          <select
            id="pref-color-mode"
            value={appearance.colorMode}
            onChange={(e) => {
              onChange({ colorMode: ColorModeSchema.parse(e.target.value) });
            }}
          >
            <option value="system">Same as system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
        <label className="hn-check">
          <input
            type="checkbox"
            checked={appearance.showKnownUsers}
            onChange={(e) => {
              onChange({ showKnownUsers: e.target.checked });
            }}
          />
          Show tags for well-known users
        </label>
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
    <section className="hn-block">
      <h2>Reading</h2>
      <div className="hn-form">
        <div className="hn-field">
          <label htmlFor="pref-default-home">Home page</label>
          <select
            id="pref-default-home"
            value={prefs.defaultHome}
            onChange={(e) => {
              onUpdatePrefs({
                defaultHome: e.target.value === "chrono" ? "chrono" : "top",
              });
            }}
          >
            <option value="top">Top stories</option>
            <option value="chrono">Chronological</option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-chrono-filter">Chrono shows</label>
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
            <option value="top50pct">Top 50%</option>
            <option value="homepage">On the homepage now</option>
            <option value="all">All homepage stories</option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-archive">Archive links</label>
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
            <option value="wayback">Wayback Machine</option>
            <option value="none">Hide archive links</option>
          </select>
        </div>

        <div className="hn-field">
          <label htmlFor="pref-x-links">X links open</label>
          <select
            id="pref-x-links"
            value={
              prefs.xMirrorPreference === "xcancel"
                ? "fxtwitter"
                : prefs.xMirrorPreference
            }
            onChange={(e) => {
              onUpdatePrefs({
                xMirrorPreference: XMirrorPreferenceSchema.parse(
                  e.target.value,
                ),
              });
            }}
          >
            <option value="original">x.com</option>
            <option value="fxtwitter">fxtwitter.com (clean preview)</option>
            <option value="vxtwitter">
              vxtwitter.com (alternative preview)
            </option>
          </select>
        </div>

        <label className="hn-check">
          <input
            type="checkbox"
            checked={prefs.openExternalInNewTab}
            onChange={(e) => {
              onUpdatePrefs({ openExternalInNewTab: e.target.checked });
            }}
          />
          Open stories in a new tab
        </label>

        <label className="hn-check">
          <input
            type="checkbox"
            checked={prefs.dimMutedSubmissions}
            onChange={(e) => {
              onUpdatePrefs({ dimMutedSubmissions: e.target.checked });
            }}
          />
          Hide stories from muted users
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
    <section className="hn-block">
      <h2>Hacker News account ({account.hnUsername})</h2>
      <p>
        {account.hnSessionValid
          ? "Connected"
          : "Expired. Sign in again to vote and reply."}
        {account.hnSyncedAt !== null && (
          <>
            , last synced{" "}
            {formatExactUnix(Date.parse(account.hnSyncedAt) / 1000)}
          </>
        )}
      </p>
      <div className="hn-form-actions">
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
    <ul className="hn-plain-list">
      {props.sessions.map((s) => (
        <li key={s.id}>
          <div>
            {s.current ? "This device" : "Other device"}
            {s.userAgent !== null && (
              <div className="hn-hint">{s.userAgent.slice(0, 90)}</div>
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
