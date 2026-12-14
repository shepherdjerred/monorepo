/**
 * Create / edit modal dialog for Security Findings.
 */
import { Field, Textarea } from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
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

const MAX_LINKED_POINTS = 200;

export type FindingFormDefaults = {
  readonly submoduleSlug?: string | null;
  readonly pointIds?: readonly string[];
};

function extractFindingFields(params: {
  readonly form: FormData;
  readonly hasPointChoices: boolean;
  readonly selectedVisiblePointIds: readonly string[];
  readonly preservedHiddenPointIds: readonly string[];
  readonly fallbackPointIds: readonly string[];
}) {
  const {
    form,
    hasPointChoices,
    selectedVisiblePointIds,
    preservedHiddenPointIds,
    fallbackPointIds,
  } = params;
  const mergedPointIds = hasPointChoices
    ? [...new Set([...preservedHiddenPointIds, ...selectedVisiblePointIds])]
    : [...fallbackPointIds];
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
    pointIds: mergedPointIds,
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
  const fallbackPointIds = useMemo(
    () => initial?.pointIds ?? defaults?.pointIds ?? [],
    [initial?.pointIds, defaults?.pointIds],
  );
  const visiblePointIds = useMemo(
    () => new Set(points.map((point) => point.id)),
    [points],
  );
  const preservedHiddenPointIds = useMemo(
    () => fallbackPointIds.filter((id) => !visiblePointIds.has(id)),
    [fallbackPointIds, visiblePointIds],
  );
  const defaultVisibleIds = useMemo(
    () => new Set(fallbackPointIds.filter((id) => visiblePointIds.has(id))),
    [fallbackPointIds, visiblePointIds],
  );
  const [selectedVisibleDraft, setSelectedVisibleDraft] =
    useState<Set<string> | null>(null);
  const selectedVisibleIds = selectedVisibleDraft ?? defaultVisibleIds;

  const totalSelectedCount =
    preservedHiddenPointIds.length + selectedVisibleIds.size;
  const atPointLimit = totalSelectedCount >= MAX_LINKED_POINTS;

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setSelectedVisibleDraft(null);
        onOpenChange(next);
      }}
      size="lg"
      title={editing ? `Edit ${initial.identifier}` : "Log security finding"}
      description="Capture severity, impact, reproduction steps, and linked attack-surface points."
      submitLabel={editing ? "Save finding" : "Log finding"}
      onSubmitForm={(form) => {
        const fields = extractFindingFields({
          form,
          hasPointChoices: points.length > 0,
          selectedVisiblePointIds: [...selectedVisibleIds],
          preservedHiddenPointIds,
          fallbackPointIds,
        });
        if (fields.pointIds.length > MAX_LINKED_POINTS) {
          return Promise.reject(
            new Error(
              `At most ${String(MAX_LINKED_POINTS)} linked points are allowed per finding.`,
            ),
          );
        }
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
        <Field
          label="Linked attack-surface points"
          hint={
            preservedHiddenPointIds.length > 0
              ? `${String(totalSelectedCount)} / ${String(MAX_LINKED_POINTS)} selected (${String(preservedHiddenPointIds.length)} additional linked point${preservedHiddenPointIds.length === 1 ? "" : "s"} outside this list will be preserved)`
              : `${String(totalSelectedCount)} / ${String(MAX_LINKED_POINTS)} selected`
          }
        >
          {() => (
            <div className="sec-point-checklist">
              {points.map((point) => {
                const checked = selectedVisibleIds.has(point.id);
                return (
                  <label key={point.id} className="sec-point-check">
                    <input
                      type="checkbox"
                      name="pointIds"
                      value={point.id}
                      checked={checked}
                      disabled={!checked && atPointLimit}
                      onChange={(event) => {
                        const isChecked = event.currentTarget.checked;
                        setSelectedVisibleDraft((prev) => {
                          const next = new Set(prev ?? defaultVisibleIds);
                          if (isChecked) {
                            if (
                              preservedHiddenPointIds.length + next.size <
                              MAX_LINKED_POINTS
                            ) {
                              next.add(point.id);
                            }
                          } else {
                            next.delete(point.id);
                          }
                          return next;
                        });
                      }}
                    />
                    <span>{point.title}</span>
                    <span className="ui-mono ui-muted">{point.filePath}</span>
                  </label>
                );
              })}
            </div>
          )}
        </Field>
      ) : null}
    </ModalFormDialog>
  );
}
