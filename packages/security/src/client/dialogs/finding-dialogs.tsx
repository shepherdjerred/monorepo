/**
 * Create / edit modal dialog for Security Findings.
 */
import { Field, Textarea } from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  FindingSeveritySchema,
  FindingStatusSchema,
  REPRODUCTION_STATUSES,
  ReproductionStatusSchema,
  type ActorInput,
  type FindingDetail,
  type ProjectSummary,
  type SecurityPointSummary,
} from "#shared/contract.ts";
import { runSecurityMutation } from "#client/api.ts";
import { ModalFormDialog } from "#client/dialogs/dialog-shell.tsx";
import {
  FINDING_STATUS_LABEL,
  REPRO_STATUS_LABEL,
  SEVERITY_LABEL,
} from "#client/format.ts";
import { formText } from "#client/ui.tsx";

export type FindingFormDefaults = {
  readonly submoduleSlug?: string | null;
  readonly pointIds?: readonly string[];
};

function extractFindingFields(
  form: FormData,
  hasPointChoices: boolean,
  fallbackPointIds: readonly string[],
) {
  const selectedPointIds = form
    .getAll("pointIds")
    .flatMap((entry) => (typeof entry === "string" ? [entry] : []));
  return {
    submoduleSlug: formText(form, "submoduleSlug") ?? null,
    title: formText(form, "title") ?? "",
    severity: FindingSeveritySchema.parse(
      formText(form, "severity") ?? "medium",
    ),
    category: formText(form, "category") ?? "other",
    cwe: formText(form, "cwe") ?? null,
    impact: formText(form, "impact") ?? "",
    description: formText(form, "description") ?? "",
    reproduction: formText(form, "reproduction") ?? "",
    reproductionStatus: ReproductionStatusSchema.parse(
      formText(form, "reproductionStatus") ?? "none",
    ),
    status: FindingStatusSchema.parse(formText(form, "status") ?? "open"),
    commit: formText(form, "commit") ?? null,
    trackerIssueKey: formText(form, "trackerIssueKey") ?? null,
    notes: formText(form, "notes") ?? "",
    pointIds: hasPointChoices ? selectedPointIds : [...fallbackPointIds],
  };
}

export function FindingFormDialog({
  open,
  onOpenChange,
  actor,
  projectSlug,
  projects,
  submodules = [],
  points = [],
  initial,
  defaults,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly projectSlug?: string;
  readonly projects?: readonly ProjectSummary[];
  readonly submodules?: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly points?: readonly SecurityPointSummary[];
  readonly initial?: FindingDetail;
  readonly defaults?: FindingFormDefaults;
  readonly onSaved?: (finding: FindingDetail) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const editing = initial !== undefined;
  const fallbackPointIds = initial?.pointIds ?? defaults?.pointIds ?? [];
  const defaultPointIds = new Set(fallbackPointIds);

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={editing ? `Edit ${initial.identifier}` : "Log security finding"}
      description="Capture severity, impact, reproduction steps, and linked attack-surface points."
      submitLabel={editing ? "Save finding" : "Log finding"}
      onSubmitForm={(form) => {
        const fields = extractFindingFields(
          form,
          points.length > 0,
          fallbackPointIds,
        );
        const targetProject =
          projectSlug ??
          initial?.projectSlug ??
          formText(form, "projectSlug") ??
          projects?.[0]?.slug ??
          "";

        return editing
          ? runSecurityMutation(queryClient, "updateFinding", {
              actor,
              ref: initial.identifier,
              ...fields,
            })
          : runSecurityMutation(queryClient, "upsertFinding", {
              actor,
              projectSlug: targetProject,
              ...fields,
            });
      }}
      {...(onSaved === undefined ? {} : { onSuccess: onSaved })}
    >
      {!editing && projectSlug === undefined && projects !== undefined ? (
        <Field label="Project">
          {(control) => (
            <select
              {...control}
              name="projectSlug"
              defaultValue={projects[0]?.slug ?? ""}
            >
              {projects.map((project) => (
                <option key={project.slug} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      <Field label="Title">
        {(control) => (
          <input
            {...control}
            name="title"
            required
            defaultValue={initial?.title ?? ""}
            placeholder="Unauthenticated SSRF in webhook preview endpoint"
          />
        )}
      </Field>
      <div className="sec-two-col">
        <Field label="Severity">
          {(control) => (
            <select
              {...control}
              name="severity"
              defaultValue={initial?.severity ?? "high"}
            >
              {FINDING_SEVERITIES.map((sev) => (
                <option key={sev} value={sev}>
                  {SEVERITY_LABEL[sev]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Status">
          {(control) => (
            <select
              {...control}
              name="status"
              defaultValue={initial?.status ?? "open"}
            >
              {FINDING_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {FINDING_STATUS_LABEL[st]}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Category">
          {(control) => (
            <input
              {...control}
              name="category"
              required
              defaultValue={initial?.category ?? "access-control"}
              placeholder="ssrf, authz, injection, crypto"
            />
          )}
        </Field>
        <Field label="CWE (optional)">
          {(control) => (
            <input
              {...control}
              name="cwe"
              defaultValue={initial?.cwe ?? ""}
              placeholder="CWE-918"
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Submodule (optional)">
          {(control) =>
            submodules.length > 0 ? (
              <select
                {...control}
                name="submoduleSlug"
                defaultValue={
                  initial?.submoduleSlug ?? defaults?.submoduleSlug ?? ""
                }
              >
                <option value="">Project-wide</option>
                {submodules.map((sub) => (
                  <option key={sub.slug} value={sub.slug}>
                    {sub.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...control}
                name="submoduleSlug"
                defaultValue={
                  initial?.submoduleSlug ?? defaults?.submoduleSlug ?? ""
                }
                placeholder="Optional submodule slug"
              />
            )
          }
        </Field>
        <Field label="Reproduction status">
          {(control) => (
            <select
              {...control}
              name="reproductionStatus"
              defaultValue={initial?.reproductionStatus ?? "none"}
            >
              {REPRODUCTION_STATUSES.map((repro) => (
                <option key={repro} value={repro}>
                  {REPRO_STATUS_LABEL[repro]}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="Impact summary">
        {(control) => (
          <input
            {...control}
            name="impact"
            defaultValue={initial?.impact ?? ""}
            placeholder="Arbitrary internal HTTP requests from the Hub pod"
          />
        )}
      </Field>
      <div className="sec-two-col">
        <Field label="Commit (optional)">
          {(control) => (
            <input
              {...control}
              name="commit"
              defaultValue={initial?.commit ?? ""}
              placeholder="a1b2c3d"
            />
          )}
        </Field>
        <Field label="Tracker issue key (optional)">
          {(control) => (
            <input
              {...control}
              name="trackerIssueKey"
              defaultValue={initial?.trackerIssueKey ?? ""}
              placeholder="AI-412"
            />
          )}
        </Field>
      </div>
      <Field label="Description (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="description"
            rows={4}
            defaultValue={initial?.description ?? ""}
            placeholder="Root cause, affected code path, and recommended fix."
          />
        )}
      </Field>
      <Field label="Reproduction guide (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="reproduction"
            rows={4}
            defaultValue={initial?.reproduction ?? ""}
            placeholder="Step-by-step reproduction commands or PoC."
          />
        )}
      </Field>
      {points.length > 0 ? (
        <Field label="Linked attack-surface points">
          {() => (
            <div className="sec-point-checklist">
              {points.map((point) => (
                <label key={point.id} className="sec-point-check">
                  <input
                    type="checkbox"
                    name="pointIds"
                    value={point.id}
                    defaultChecked={defaultPointIds.has(point.id)}
                  />
                  <span>{point.title}</span>
                  <span className="ui-mono ui-muted">{point.filePath}</span>
                </label>
              ))}
            </div>
          )}
        </Field>
      ) : null}
    </ModalFormDialog>
  );
}
