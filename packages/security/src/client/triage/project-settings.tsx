import {
  Section,
  State,
  Banner,
  Field,
  FormActions,
  Textarea,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { projectQuery, runSecurityMutation } from "#client/api.ts";
import {
  errorMessage,
  formText,
  SecurityLoadError,
  SecurityRefreshWarning,
} from "#client/ui.tsx";
import { AssessmentPanel } from "#client/triage/assessment.tsx";
import type { ActorInput, ProjectSummary } from "#shared/contract.ts";
import { useState } from "react";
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

export function ProjectSettings({
  projectSlug,
  actor,
}: {
  readonly projectSlug: string;
  readonly actor: ActorInput;
}) {
  const projectResult = useQuery(projectQuery(projectSlug));
  const project = Loaded.fromQueryOutcome(projectResult);
  return (
    <>
      {" "}
      <Section title="Security assessment">
        <AssessmentPanel projectSlug={projectSlug} />
      </Section>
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
    </>
  );
}
