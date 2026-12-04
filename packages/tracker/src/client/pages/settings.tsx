import { useState, type CSSProperties } from "react";
import {
  Button,
  DataTable,
  Field,
  FormActions,
  Section,
  Select,
  tokens,
  type ThemePreference,
} from "@shepherdjerred/console-ui";
import { flushSync } from "react-dom";
import { useMutation } from "@tanstack/react-query";
import type { BootstrapData } from "#client/data/api.ts";
import {
  archiveProject,
  createLabel,
  createProject,
  createState,
  deleteLabel,
} from "#client/data/catalog-mutations.ts";
import { ActorSchema, type ActorEnvelope } from "#shared/actor.ts";
import { StateTypeSchema } from "#shared/schema.ts";
import {
  clearSavedActor,
  hasSavedActor,
  saveActor,
  useCurrentActor,
} from "#client/data/identity.ts";
import { ActorIdentityForm } from "#client/shell/navigation.tsx";
import { ActorChip, Swatch } from "#client/ui/ui.tsx";
import { notify } from "#client/ui/toast.ts";
import { trackerTheme } from "#client/ui/theme.ts";
import { FeedbackSettings } from "#client/feedback/feedback-settings.tsx";
import { originOf, revealTheme } from "#client/feedback/motion.ts";

function IdentitySection({
  actor,
  saved,
}: {
  actor: ActorEnvelope;
  saved: boolean;
}) {
  const isJerred = actor.key === "human:jerred" && actor.kind === "human";
  return (
    <Section title="Your identity">
      <div className="ui-section-body settings-body">
        <p className="muted">
          Changes are attributed to this actor. Tracker is private to the
          tailnet and does not use accounts.
        </p>
        <div className="settings-identity-current">
          <ActorChip actor={actor} />
          <code>{actor.key}</code>
        </div>
        {(!isJerred || saved) && (
          <div className="settings-actions">
            {!isJerred && (
              <Button
                onClick={() => {
                  saveActor(
                    ActorSchema.parse({
                      key: "human:jerred",
                      kind: "human",
                      name: "Jerred",
                    }),
                  );
                  notify("Identity saved");
                }}
              >
                Claim Jerred (human:jerred)
              </Button>
            )}
            {saved && (
              <Button
                onClick={() => {
                  clearSavedActor();
                  notify("Using session identity");
                }}
              >
                Use Unclaimed / Automation session
              </Button>
            )}
          </div>
        )}
        <ActorIdentityForm
          key={`${actor.key}\u0000${actor.kind}\u0000${actor.name}`}
          actor={actor}
          idPrefix="settings-identity"
        />
      </div>
    </Section>
  );
}

type PreviewStyle = CSSProperties & {
  "--preview-bg": string;
  "--preview-panel": string;
  "--preview-line": string;
  "--preview-dark-panel": string;
};

/**
 * A theme preview draws its own theme whichever one is showing, so it takes
 * console-ui's bg, panel and line for that theme (System splits the light
 * and dark panels) rather than the live `--ui-*` values.
 */
function previewStyle(value: ThemePreference): PreviewStyle {
  const shown = tokens[value === "dark" ? "dark" : "light"];
  return {
    "--preview-bg": shown.bg,
    "--preview-panel": shown.panel,
    "--preview-line": shown.line,
    "--preview-dark-panel": tokens.dark.panel,
  };
}

export function Settings({
  bootstrap,
  teamKey: currentTeamKey,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
}) {
  const theme = trackerTheme.useThemePreference();
  const actor = useCurrentActor();
  const saved = hasSavedActor();
  const [teamKey, setTeam] = useState(currentTeamKey);
  const [labelName, setLabelName] = useState("");
  const [color, setColor] = useState("#8b5cf6");
  const [projectName, setProjectName] = useState("");
  const [slug, setSlug] = useState("");
  const [stateName, setStateName] = useState("");
  const [stateType, setStateType] = useState("unstarted");
  // Each change shows in the catalog at once; a refused one is taken back,
  // reported as a toast, and leaves the form filled in to try again.
  const label = useMutation({
    mutationFn: () => createLabel({ teamKey, name: labelName, color }),
    onSuccess: (outcome) => {
      if (outcome.ok) {
        setLabelName("");
      }
    },
  });
  const project = useMutation({
    mutationFn: () => createProject({ slug, name: projectName, color }),
    onSuccess: (outcome) => {
      if (outcome.ok) {
        setProjectName("");
        setSlug("");
      }
    },
  });
  const state = useMutation({
    mutationFn: () =>
      createState({
        teamKey,
        name: stateName,
        color,
        type: StateTypeSchema.parse(stateType),
        position: bootstrap.states.length,
      }),
    onSuccess: (outcome) => {
      if (outcome.ok) {
        setStateName("");
      }
    },
  });
  const team = bootstrap.teams.find((t) => t.key === teamKey);
  const labels = bootstrap.labels.filter((l) => l.teamId === team?.id);
  const states = bootstrap.states.filter((st) => st.teamId === team?.id);
  return (
    <>
      <Section title="Appearance">
        <div className="ui-section-body settings-body">
          <p className="muted">Choose how Tracker looks on this device.</p>
          <div className="theme-options">
            {(["system", "light", "dark"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={theme === value}
                className={`theme-option${theme === value ? " selected" : ""}`}
                onClick={(event) => {
                  // The new theme spreads from the button that chose it.
                  revealTheme(() => {
                    flushSync(() => {
                      trackerTheme.setThemePreference(value);
                    });
                  }, originOf(event));
                }}
              >
                <div
                  className={`theme-preview theme-${value}`}
                  style={previewStyle(value)}
                  aria-hidden="true"
                >
                  <span className="theme-bar" />
                  <span className="theme-bar" />
                  <span className="theme-bar" />
                </div>
                {value[0]?.toUpperCase()}
                {value.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </Section>
      <FeedbackSettings />
      <IdentitySection
        key={`${actor.key}\u0000${actor.kind}\u0000${actor.name}`}
        actor={actor}
        saved={saved}
      />
      <Section title="Workspace">
        <div className="ui-section-body settings-fields">
          <Field label="Team" id="settings-team">
            {(control) => (
              <Select
                id={control.id}
                label="Team"
                value={teamKey}
                options={bootstrap.teams.map((t) => ({
                  value: t.key,
                  label: `${t.name} (${t.key})`,
                }))}
                onValueChange={setTeam}
              />
            )}
          </Field>
          <Field label="Color" id="settings-color">
            {(control) => (
              <input
                {...control}
                type="color"
                value={color}
                onChange={(e) => {
                  setColor(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
      </Section>
      <Section title="Labels" count={labels.length}>
        <DataTable
          caption="Labels"
          hideCaption
          stack
          rows={labels}
          rowKey={(l) => l.id}
          emptyMessage="No labels."
          columns={[
            {
              key: "name",
              header: "Label",
              fill: true,
              render: (l) => (
                <span className="cell-mark">
                  <Swatch color={l.color} />
                  {l.name}
                </span>
              ),
            },
            {
              key: "actions",
              header: "Actions",
              align: "right",
              render: (l) => (
                <Button
                  variant="danger"
                  disabled={!bootstrap.writesEnabled}
                  aria-label={`Delete label ${l.name}`}
                  onClick={() => {
                    void deleteLabel(teamKey, l);
                  }}
                >
                  Delete
                </Button>
              ),
            },
          ]}
        />
        <form
          className="ui-section-body stack-form"
          onSubmit={(e) => {
            e.preventDefault();
            label.mutate();
          }}
        >
          <Field label="New label name">
            {(control) => (
              <input
                {...control}
                placeholder="Label name"
                required
                value={labelName}
                onChange={(e) => {
                  setLabelName(e.target.value);
                }}
              />
            )}
          </Field>
          <FormActions
            submit="Create label"
            pending={!bootstrap.writesEnabled || label.isPending}
            pendingLabel={label.isPending ? "Creating…" : "Create label"}
          />
        </form>
      </Section>
      <Section title="Workflow states" count={states.length}>
        <DataTable
          caption="Workflow states"
          hideCaption
          stack
          rows={states}
          rowKey={(st) => st.id}
          emptyMessage="No workflow states."
          columns={[
            {
              key: "name",
              header: "State",
              fill: true,
              render: (st) => (
                <span className="cell-mark">
                  <Swatch color={st.color} />
                  {st.name}
                </span>
              ),
            },
            { key: "type", header: "Type", render: (st) => st.type },
          ]}
        />
        <form
          className="ui-section-body stack-form"
          onSubmit={(e) => {
            e.preventDefault();
            state.mutate();
          }}
        >
          <Field label="New state name">
            {(control) => (
              <input
                {...control}
                placeholder="State name"
                required
                value={stateName}
                onChange={(e) => {
                  setStateName(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label="State type" id="settings-state-type">
            {(control) => (
              <Select
                id={control.id}
                label="State type"
                value={stateType}
                options={StateTypeSchema.options.map((type) => ({
                  value: type,
                  label: type,
                }))}
                onValueChange={setStateType}
              />
            )}
          </Field>
          <FormActions
            submit="Create state"
            pending={!bootstrap.writesEnabled || state.isPending}
            pendingLabel={state.isPending ? "Creating…" : "Create state"}
          />
        </form>
      </Section>
      <Section title="Projects" count={bootstrap.projects.length}>
        <DataTable
          caption="Projects"
          hideCaption
          stack
          rows={bootstrap.projects}
          rowKey={(p) => p.id}
          emptyMessage="No projects."
          columns={[
            {
              key: "name",
              header: "Project",
              fill: true,
              render: (p) => (
                <span className="cell-mark">
                  <Swatch color={p.color} />
                  {p.name}
                  {p.archivedAt === null ? "" : " · archived"}
                </span>
              ),
            },
            {
              key: "actions",
              header: "Actions",
              align: "right",
              render: (p) =>
                p.archivedAt === null ? (
                  <Button
                    disabled={!bootstrap.writesEnabled}
                    aria-label={`Archive project ${p.name}`}
                    onClick={() => {
                      void archiveProject(p);
                    }}
                  >
                    Archive
                  </Button>
                ) : null,
            },
          ]}
        />
        <form
          className="ui-section-body stack-form"
          onSubmit={(e) => {
            e.preventDefault();
            project.mutate();
          }}
        >
          <Field label="Project name">
            {(control) => (
              <input
                {...control}
                placeholder="Project name"
                value={projectName}
                onChange={(e) => {
                  setProjectName(e.target.value);
                }}
                required
              />
            )}
          </Field>
          <Field label="Project slug" hint="Lowercase words joined by hyphens.">
            {(control) => (
              <input
                {...control}
                placeholder="project-slug"
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                }}
                required
              />
            )}
          </Field>
          <FormActions
            submit="Create project"
            pending={!bootstrap.writesEnabled || project.isPending}
            pendingLabel={project.isPending ? "Creating…" : "Create project"}
          />
        </form>
      </Section>
    </>
  );
}
