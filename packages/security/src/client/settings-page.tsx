/**
 * Project Settings page (`/security/$project/settings`).
 * Edit project metadata, delete project, and manage submodules.
 */
import {
  Banner,
  Button,
  Chip,
  Field,
  FormActions,
  Section,
  State,
  Textarea,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FolderPlusIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type {
  ActorInput,
  ProjectSummary,
  SubmoduleSummary,
} from "#shared/contract.ts";
import {
  actingActor,
  projectQuery,
  runSecurityMutation,
  submodulesQuery,
  viewerQuery,
} from "#client/api.ts";
import {
  ConfirmDeleteDialog,
  SubmoduleFormDialog,
} from "#client/dialogs/dialogs.tsx";
import { SecurityProjectShell } from "#client/layout.tsx";
import { SECURITY_BASE_PATH } from "#client/paths.ts";
import {
  errorMessage,
  ExposureChip,
  formText,
  SecurityLoadError,
  SecurityRefreshWarning,
} from "#client/ui.tsx";

function ProjectDetailsForm({
  project,
  actor,
}: {
  readonly project: ProjectSummary;
  readonly actor: ActorInput;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);

  const submit = async (formEl: HTMLFormElement) => {
    setPending(true);
    setError(null);
    setSavedBanner(false);
    try {
      const form = new FormData(formEl);
      const name = formText(form, "name") ?? project.name;
      const repoUrl = formText(form, "repoUrl") ?? null;
      const defaultBranch =
        formText(form, "defaultBranch") ?? project.defaultBranch;
      const description = formText(form, "description") ?? "";
      await runSecurityMutation(queryClient, "upsertProject", {
        actor,
        slug: project.slug,
        name,
        repoUrl,
        defaultBranch,
        description,
      });
      setSavedBanner(true);
    } catch (error_: unknown) {
      setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="sec-fields sec-form sec-form-narrow"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      {savedBanner ? (
        <Banner severity="ok" role="status">
          Project settings saved.
        </Banner>
      ) : null}
      {error === null ? null : (
        <Banner severity="error" role="alert">
          {error}
        </Banner>
      )}
      <div className="sec-two-col">
        <Field label="Slug" hint="Immutable project URL slug">
          {(control) => (
            <input {...control} value={project.slug} disabled readOnly />
          )}
        </Field>
        <Field label="Project name">
          {(control) => (
            <input
              {...control}
              name="name"
              required
              defaultValue={project.name}
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Repository URL">
          {(control) => (
            <input
              {...control}
              name="repoUrl"
              type="url"
              defaultValue={project.repoUrl ?? ""}
              placeholder="https://github.com/org/repo"
            />
          )}
        </Field>
        <Field label="Default branch">
          {(control) => (
            <input
              {...control}
              name="defaultBranch"
              defaultValue={project.defaultBranch}
            />
          )}
        </Field>
      </div>
      <Field label="Description">
        {(control) => (
          <Textarea
            {...control}
            name="description"
            rows={3}
            defaultValue={project.description}
          />
        )}
      </Field>
      <FormActions
        pending={pending}
        pendingLabel="Saving…"
        submit="Save project"
      />
    </form>
  );
}

export function ProjectSettingsPage({
  projectSlug,
}: {
  readonly projectSlug: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [addSubOpen, setAddSubOpen] = useState(false);
  const [editSub, setEditSub] = useState<SubmoduleSummary | null>(null);
  const [deleteSub, setDeleteSub] = useState<SubmoduleSummary | null>(null);
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);

  const projectResult = useQuery(projectQuery(projectSlug));
  const project = Loaded.fromQueryOutcome(projectResult);
  const submodulesResult = useQuery(submodulesQuery(projectSlug));
  const submodules = Loaded.fromQueryOutcome(submodulesResult);
  const viewerResult = useQuery(viewerQuery());
  const actor = actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );

  const loadedProject = Loaded.getOrElse(project, null);
  const loadedSubmodules = Loaded.getOrElse(submodules, null);

  return (
    <SecurityProjectShell
      projectSlug={projectSlug}
      tab="settings"
      {...(loadedProject === null ? {} : { title: loadedProject.name })}
    >
      <title>{`Settings · ${loadedProject?.name ?? projectSlug} · Security · Hub`}</title>

      <Section title="Project details">
        <LoadingBlock
          values={{ project }}
          fallback={<State kind="loading">Loading project settings…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Project unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={project.fetching}
              retry={() => {
                void projectResult.refetch();
              }}
            />
          )}
        >
          {({ project: current }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              <ProjectDetailsForm
                key={current.updatedAt}
                project={current}
                actor={actor}
              />
            </>
          )}
        </LoadingBlock>
      </Section>

      <Section
        title="Submodules"
        {...(loadedSubmodules === null
          ? {}
          : { count: loadedSubmodules.length })}
        actions={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setAddSubOpen(true);
            }}
          >
            <FolderPlusIcon aria-hidden="true" />
            Add submodule
          </Button>
        }
      >
        <LoadingBlock
          values={{ submodules }}
          fallback={<State kind="loading">Loading submodules…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Submodules unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={submodules.fetching}
              retry={() => {
                void submodulesResult.refetch();
              }}
            />
          )}
        >
          {({ submodules: rows }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              {rows.length === 0 ? (
                <State kind="empty">
                  No submodules defined yet. Add one to organize the attack
                  surface map.
                </State>
              ) : (
                <div className="ui-table-scroll" role="region" tabIndex={0}>
                  <table className="ui-table" data-stack>
                    <thead>
                      <tr>
                        <th scope="col">Submodule</th>
                        <th scope="col">Exposure</th>
                        <th scope="col">Path globs</th>
                        <th scope="col" className="ui-num">
                          Points
                        </th>
                        <th scope="col" className="ui-num">
                          Order
                        </th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((sub) => (
                        <tr key={sub.id}>
                          <th scope="row">
                            <div>{sub.name}</div>
                            <span className="ui-mono ui-muted">{sub.slug}</span>
                          </th>
                          <td data-label="Exposure">
                            <ExposureChip exposure={sub.exposure} />
                          </td>
                          <td data-label="Path globs">
                            {sub.pathGlobs.length === 0 ? (
                              <span className="ui-muted">—</span>
                            ) : (
                              <span className="ui-chips">
                                {sub.pathGlobs.map((glob) => (
                                  <Chip key={glob}>{glob}</Chip>
                                ))}
                              </span>
                            )}
                          </td>
                          <td data-label="Points" className="ui-num">
                            {String(sub.verifiedPointCount)}/
                            {String(sub.pointCount)}
                          </td>
                          <td data-label="Order" className="ui-num">
                            {sub.sortOrder}
                          </td>
                          <td data-label="Actions">
                            <div className="sec-row-center">
                              <Button
                                type="button"
                                onClick={() => {
                                  setEditSub(sub);
                                }}
                              >
                                <PencilIcon aria-hidden="true" />
                                Edit
                              </Button>
                              <Button
                                type="button"
                                variant="danger"
                                onClick={() => {
                                  setDeleteSub(sub);
                                }}
                              >
                                <Trash2Icon aria-hidden="true" />
                                Delete
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </LoadingBlock>
      </Section>

      {loadedProject === null ? null : (
        <Section title="Danger zone">
          <div className="sec-danger-zone">
            <div>
              <strong className="ui-strong">Delete {loadedProject.name}</strong>
              <p className="ui-muted">
                Permanently deletes this project, all submodules, mapped
                attack-surface points, findings, scans, and learnings.
              </p>
            </div>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                setDeleteProjectOpen(true);
              }}
            >
              <Trash2Icon aria-hidden="true" />
              Delete project
            </Button>
          </div>
        </Section>
      )}

      <SubmoduleFormDialog
        open={addSubOpen}
        onOpenChange={setAddSubOpen}
        actor={actor}
        projectSlug={projectSlug}
      />
      {editSub === null ? null : (
        <SubmoduleFormDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditSub(null);
          }}
          actor={actor}
          projectSlug={projectSlug}
          initial={editSub}
        />
      )}
      {deleteSub === null ? null : (
        <ConfirmDeleteDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteSub(null);
          }}
          title={`Delete submodule "${deleteSub.name}"?`}
          description="Removes this submodule and all attack-surface points mapped under it."
          onConfirm={async () => {
            await runSecurityMutation(queryClient, "deleteSubmodule", {
              actor,
              projectSlug,
              slug: deleteSub.slug,
            });
            setDeleteSub(null);
          }}
        />
      )}
      {loadedProject === null ? null : (
        <ConfirmDeleteDialog
          open={deleteProjectOpen}
          onOpenChange={setDeleteProjectOpen}
          title={`Delete project "${loadedProject.name}"?`}
          description="This action cannot be undone. All security data for this project will be deleted."
          confirmLabel="Delete project"
          onConfirm={async () => {
            await runSecurityMutation(queryClient, "deleteProject", {
              actor,
              slug: loadedProject.slug,
            });
            void navigate({ href: SECURITY_BASE_PATH });
          }}
        />
      )}
    </SecurityProjectShell>
  );
}
