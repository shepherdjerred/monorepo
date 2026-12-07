/**
 * Modal CRUD dialogs for Projects, Submodules, and destructive confirmations.
 */
import {
  Button,
  Dialog,
  DialogClose,
  Field,
  Textarea,
} from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  EXPOSURE_LEVELS,
  ExposureLevelSchema,
  type ActorInput,
  type ExposureLevel,
  type ProjectSummary,
  type SubmoduleSummary,
} from "#shared/contract.ts";
import { runSecurityMutation } from "#client/api.ts";
import { ModalFormDialog } from "#client/dialogs/dialog-shell.tsx";
import { EXPOSURE_LABEL } from "#client/format.ts";
import {
  errorMessage,
  formText,
  parseCsvList,
  parseOptionalInt,
} from "#client/ui.tsx";

export function ProjectFormDialog({
  open,
  onOpenChange,
  actor,
  initial,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly initial?: ProjectSummary;
  readonly onSaved?: (project: ProjectSummary) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const editing = initial !== undefined;

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit ${initial.name}` : "New security project"}
      description="Projects group attack-surface submodules, mapped points, findings, scans, and learnings."
      submitLabel={editing ? "Save project" : "Create project"}
      onSubmitForm={(form) => {
        const slug = editing
          ? initial.slug
          : (formText(form, "slug") ?? "").toLowerCase();
        return runSecurityMutation(queryClient, "upsertProject", {
          actor,
          slug,
          name: formText(form, "name") ?? "",
          repoUrl: formText(form, "repoUrl") ?? null,
          defaultBranch: formText(form, "defaultBranch") ?? "main",
          description: formText(form, "description") ?? "",
        });
      }}
      {...(onSaved === undefined ? {} : { onSuccess: onSaved })}
    >
      <div className="sec-two-col">
        <Field
          label="Slug"
          hint={editing ? "Immutable URL identifier" : "Lowercase kebab-case"}
        >
          {(control) => (
            <input
              {...control}
              name="slug"
              required
              disabled={editing}
              defaultValue={initial?.slug ?? ""}
              placeholder="monorepo"
            />
          )}
        </Field>
        <Field label="Name">
          {(control) => (
            <input
              {...control}
              name="name"
              required
              defaultValue={initial?.name ?? ""}
              placeholder="Homelab Monorepo"
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Repository URL (optional)">
          {(control) => (
            <input
              {...control}
              name="repoUrl"
              type="url"
              defaultValue={initial?.repoUrl ?? ""}
              placeholder="https://github.com/org/repo"
            />
          )}
        </Field>
        <Field label="Default branch">
          {(control) => (
            <input
              {...control}
              name="defaultBranch"
              defaultValue={initial?.defaultBranch ?? "main"}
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
            defaultValue={initial?.description ?? ""}
            placeholder="Scope and threat-model summary for this project."
          />
        )}
      </Field>
    </ModalFormDialog>
  );
}

export function SubmoduleFormDialog({
  open,
  onOpenChange,
  actor,
  projectSlug,
  initial,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly initial?: SubmoduleSummary;
  readonly onSaved?: (submodule: SubmoduleSummary) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const editing = initial !== undefined;

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit submodule: ${initial.name}` : "Add submodule"}
      description="Submodules form the rows of the attack surface matrix."
      submitLabel={editing ? "Save submodule" : "Add submodule"}
      onSubmitForm={(form) => {
        const slug = editing
          ? initial.slug
          : (formText(form, "slug") ?? "").toLowerCase();
        const exposure: ExposureLevel = ExposureLevelSchema.parse(
          formText(form, "exposure") ?? "unknown",
        );
        return runSecurityMutation(queryClient, "upsertSubmodule", {
          actor,
          projectSlug,
          slug,
          name: formText(form, "name") ?? "",
          exposure,
          pathGlobs: parseCsvList(formText(form, "pathGlobs")),
          sortOrder: parseOptionalInt(formText(form, "sortOrder")) ?? 0,
          description: formText(form, "description") ?? "",
        });
      }}
      {...(onSaved === undefined ? {} : { onSuccess: onSaved })}
    >
      <div className="sec-two-col">
        <Field label="Slug" hint="Lowercase kebab-case">
          {(control) => (
            <input
              {...control}
              name="slug"
              required
              disabled={editing}
              defaultValue={initial?.slug ?? ""}
              placeholder="alert-dashboard"
            />
          )}
        </Field>
        <Field label="Name">
          {(control) => (
            <input
              {...control}
              name="name"
              required
              defaultValue={initial?.name ?? ""}
              placeholder="Hub Dashboard"
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Exposure">
          {(control) => (
            <select
              {...control}
              name="exposure"
              defaultValue={initial?.exposure ?? "tailnet"}
            >
              {EXPOSURE_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {EXPOSURE_LABEL[level]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Sort order">
          {(control) => (
            <input
              {...control}
              name="sortOrder"
              type="number"
              defaultValue={String(initial?.sortOrder ?? 0)}
            />
          )}
        </Field>
      </div>
      <Field
        label="Path globs"
        hint="Comma or newline separated (e.g. packages/hub/src/**)"
      >
        {(control) => (
          <input
            {...control}
            name="pathGlobs"
            defaultValue={(initial?.pathGlobs ?? []).join(", ")}
            placeholder="packages/alert-dashboard/**"
          />
        )}
      </Field>
      <Field label="Description">
        {(control) => (
          <Textarea
            {...control}
            name="description"
            rows={2}
            defaultValue={initial?.description ?? ""}
          />
        )}
      </Field>
    </ModalFormDialog>
  );
}

export function ConfirmDeleteDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Delete",
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel?: string;
  readonly onConfirm: () => Promise<void>;
}): React.JSX.Element {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (error_: unknown) {
      setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      size="sm"
      title={title}
      description={description}
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
          <Button
            type="button"
            variant="danger"
            disabled={pending}
            onClick={() => {
              void run();
            }}
          >
            {pending ? "Deleting…" : confirmLabel}
          </Button>
        </>
      }
    >
      {error === null ? null : (
        <p className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
