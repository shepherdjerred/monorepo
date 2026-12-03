import { useState } from "react";
import { Link, NavLink } from "react-router";
import {
  Activity,
  Folder,
  Keyboard,
  LayoutGrid,
  List,
  Settings2,
  Users,
  MessagesSquare,
} from "lucide-react";
import {
  Button,
  SidebarGroup,
  SidebarItem,
  type AppSwitcherEntry,
  type SidebarLinkProps,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { ActorSchema, type ActorEnvelope } from "#shared/actor.ts";
import type { BootstrapData } from "#client/data/api.ts";
import {
  clearSavedActor,
  hasSavedActor,
  saveActor,
  useCurrentActor,
} from "#client/data/identity.ts";
import { ActorChip, Avatar, ErrorNotice, Swatch } from "#client/ui/ui.tsx";
import { Dialog } from "@shepherdjerred/console-ui";
import { notify } from "#client/ui/toast.ts";
import { rememberTeam } from "./team.ts";
import { ViewsNav } from "#client/saved-views/views-nav.tsx";

const links = [
  { name: "Issues", path: "/issues", icon: List },
  { name: "Board", path: "/board", icon: LayoutGrid },
  { name: "Forum", path: "/forum", icon: MessagesSquare },
  { name: "Projects", path: "/projects", icon: Folder },
  { name: "Actors", path: "/actors", icon: Users },
  { name: "Activity", path: "/activity", icon: Activity },
];
/** Every console, Tracker marked current; each opens in this tab. */
export const switcherApps: readonly AppSwitcherEntry[] = CONSOLE_LINKS.map(
  ({ label, url, group }) => ({ label, url, group }),
);
export const currentApp = { label: "Tracker", mark: "T" } as const;

/**
 * Tracker's navigation, declared once for console-ui's `ConsoleShell`: the
 * workspace pages, saved views, teams and projects. The shell draws it in
 * the sidebar and in the phone drawer, which passes `close` so a followed
 * link shuts the drawer.
 */
export function TrackerNav({
  bootstrap,
  teamKey,
  close,
}: {
  bootstrap: BootstrapData | undefined;
  teamKey: string | undefined;
  close?: (() => void) | undefined;
}) {
  const sidebarLink = ({ href, ...props }: SidebarLinkProps) => (
    <NavLink to={href} onClick={close} {...props} />
  );
  return (
    <>
      <SidebarGroup label="Workspace">
        {links.map((link) => (
          <SidebarItem
            key={link.path}
            href={link.path}
            label={link.name}
            icon={link.icon}
            renderLink={sidebarLink}
          />
        ))}
      </SidebarGroup>
      {bootstrap !== undefined && teamKey !== undefined && (
        <ViewsNav bootstrap={bootstrap} teamKey={teamKey} onNavigate={close} />
      )}
      {bootstrap !== undefined && (
        <SidebarGroup label="Teams">
          {bootstrap.teams.map((team) => (
            <li key={team.id}>
              <Link
                to={`/issues?team=${team.key}`}
                className="ui-nav-item team-link"
                data-current-team={teamKey === team.key ? "" : undefined}
                onClick={() => {
                  rememberTeam(team.key);
                  close?.();
                }}
              >
                <span className="team-icon" aria-hidden="true">
                  {team.key}
                </span>
                <span className="ui-nav-text">{team.name}</span>
              </Link>
            </li>
          ))}
        </SidebarGroup>
      )}
      {bootstrap !== undefined && (
        <SidebarGroup label="Projects">
          {bootstrap.projects
            .filter(({ archivedAt }) => archivedAt === null)
            .map((project) => (
              <li key={project.id}>
                <NavLink
                  to={`/projects/${project.slug}`}
                  className="ui-nav-item project-link"
                  onClick={close}
                >
                  <span className="ui-nav-icon project-icon" aria-hidden="true">
                    <Swatch color={project.color} />
                  </span>
                  <span className="ui-nav-text">{project.name}</span>
                </NavLink>
              </li>
            ))}
        </SidebarGroup>
      )}
    </>
  );
}

/**
 * Above the theme row in the sidebar and at the foot of the phone drawer:
 * who this browser acts as, Settings and the shortcut sheet. Each one shuts
 * the drawer first, so a dialog never opens behind it.
 */
export function TrackerFooter({
  help,
  identity,
  close,
}: {
  help: () => void;
  identity: () => void;
  close?: (() => void) | undefined;
}) {
  const actor = useCurrentActor();
  return (
    <>
      <button
        type="button"
        className="ui-nav-item identity-button"
        aria-haspopup="dialog"
        onClick={() => {
          close?.();
          identity();
        }}
      >
        <Avatar actor={actor} decorative />
        <span className="ui-nav-text">
          <span className="sr-only">Acting as </span>
          {actor.name}
        </span>
      </button>
      <NavLink to="/settings" className="ui-nav-item" onClick={close}>
        <Settings2 className="ui-nav-icon" aria-hidden="true" />
        <span className="ui-nav-text">Settings</span>
      </NavLink>
      <button
        type="button"
        className="ui-nav-item"
        aria-keyshortcuts="?"
        onClick={() => {
          close?.();
          help();
        }}
      >
        <Keyboard className="ui-nav-icon" aria-hidden="true" />
        <span className="ui-nav-text">Keyboard shortcuts</span>{" "}
        <kbd className="ui-nav-count">?</kbd>
      </button>
    </>
  );
}

export function ActorIdentityForm({
  actor,
  idPrefix,
  className,
  footerNote,
  onSaved,
}: {
  actor: ActorEnvelope;
  idPrefix: string;
  className?: string;
  footerNote?: string;
  onSaved?: () => void;
}) {
  const [name, setName] = useState(actor.name);
  const [key, setKey] = useState(actor.key);
  const [kind, setKind] = useState<ActorEnvelope["kind"]>(actor.kind);
  const [error, setError] = useState<unknown>();
  const clearError = () => {
    if (error !== undefined) {
      setError(undefined);
    }
  };
  const nameField = (
    <label htmlFor={`${idPrefix}-name`}>
      Name
      <input
        id={`${idPrefix}-name`}
        value={name}
        required
        onChange={(event) => {
          setName(event.target.value);
          clearError();
        }}
      />
    </label>
  );
  const kindField = (
    <label htmlFor={`${idPrefix}-kind`}>
      Kind
      <select
        id={`${idPrefix}-kind`}
        value={kind}
        onChange={(event) => {
          setKind(ActorSchema.shape.kind.parse(event.target.value));
          clearError();
        }}
      >
        {ActorSchema.shape.kind.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
  const keyField = (
    <label htmlFor={`${idPrefix}-key`}>
      Actor key
      <input
        id={`${idPrefix}-key`}
        value={key}
        required
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(event) => {
          setKey(event.target.value);
          clearError();
        }}
      />
    </label>
  );
  return (
    <form
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          saveActor(ActorSchema.parse({ key, name, kind }));
          setError(undefined);
          notify("Identity saved");
          onSaved?.();
        } catch (error_) {
          setError(error_);
        }
      }}
    >
      {footerNote === undefined ? (
        <>
          {nameField}
          {keyField}
          {kindField}
          <Button type="submit" variant="primary">
            Save identity
          </Button>
          {error !== undefined && <ErrorNotice error={error} />}
        </>
      ) : (
        <>
          <div className="form-selects">
            {nameField}
            {kindField}
          </div>
          {keyField}
          {error !== undefined && <ErrorNotice error={error} />}
          <div className="modal-footer">
            <span className="muted">{footerNote}</span>
            <Button type="submit" variant="primary">
              Save identity
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

export function IdentityModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const actor = useCurrentActor();
  const saved = hasSavedActor();
  const isJerred = actor.key === "human:jerred" && actor.kind === "human";
  return (
    <Dialog
      title="Browser identity"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      size="md"
    >
      <div className="identity-current">
        <ActorChip actor={actor} />
        <code className="identifier">{actor.key}</code>
      </div>
      <p className="muted identity-copy">
        Unclaimed browsers use a non-human session actor so automation never
        impersonates a person. Claim your profile or set an explicit actor.
      </p>
      <div className="identity-presets">
        <button
          type="button"
          className={isJerred ? "selected" : ""}
          aria-pressed={isJerred}
          onClick={() => {
            saveActor(
              ActorSchema.parse({
                key: "human:jerred",
                kind: "human",
                name: "Jerred",
              }),
            );
            notify("Identity saved");
            onClose();
          }}
        >
          Use Jerred (human:jerred)
        </button>
        <button
          type="button"
          className={saved ? "" : "selected"}
          aria-pressed={!saved}
          onClick={() => {
            clearSavedActor();
            notify("Using session identity");
            onClose();
          }}
        >
          Use Unclaimed / Automation session
        </button>
      </div>
      <ActorIdentityForm
        key={`${actor.key}\u0000${actor.kind}\u0000${actor.name}`}
        actor={actor}
        idPrefix="identity-modal"
        className="identity-form"
        footerNote="Saved to this browser profile"
        onSaved={onClose}
      />
    </Dialog>
  );
}
