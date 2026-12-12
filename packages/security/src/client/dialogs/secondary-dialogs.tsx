/**
 * Modal dialogs for Learnings and Scan logs.
 */
import { Field, Textarea } from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ActorInput,
  LearningSummary,
  ScanSummary,
} from "#shared/contract.ts";
import { runSecurityMutation } from "#client/api.ts";
import { ModalFormDialog } from "#client/dialogs/dialog-shell.tsx";
import { formText, parseCsvList, parseOptionalInt } from "#client/ui.tsx";

export type LearningInitialValues = {
  readonly id?: string;
  readonly submoduleSlug?: string | null;
  readonly submoduleName?: string | null;
  readonly title?: string;
  readonly body?: string;
  readonly tags?: readonly string[];
};

export function LearningFormDialog({
  open,
  onOpenChange,
  actor,
  projectSlug,
  submodules,
  initial,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly initial?: LearningInitialValues;
  readonly onSaved?: (learning: LearningSummary) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const editing = initial?.id !== undefined;
  const preservedSubmodule =
    initial?.submoduleSlug !== undefined &&
    initial.submoduleSlug !== null &&
    initial.submoduleSlug !== "" &&
    !submodules.some((sub) => sub.slug === initial.submoduleSlug)
      ? {
          slug: initial.submoduleSlug,
          name: initial.submoduleName ?? initial.submoduleSlug,
        }
      : null;

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={editing ? "Edit learning" : "Add security learning"}
      description="Record invariants, intentional trust assumptions, or false-positive rationales for future audits."
      submitLabel={editing ? "Save learning" : "Add learning"}
      onSubmitForm={(form) =>
        runSecurityMutation(queryClient, "upsertLearning", {
          actor,
          ...(initial?.id === undefined ? {} : { id: initial.id }),
          projectSlug,
          submoduleSlug: formText(form, "submoduleSlug") ?? null,
          title: formText(form, "title") ?? "",
          body: formText(form, "body") ?? "",
          tags: parseCsvList(formText(form, "tags")),
        })
      }
      {...(onSaved === undefined ? {} : { onSuccess: onSaved })}
    >
      <Field label="Title">
        {(control) => (
          <input
            {...control}
            name="title"
            required
            defaultValue={initial?.title ?? ""}
            placeholder="Tailscale ingress enforces identity before Hono middleware"
          />
        )}
      </Field>
      <div className="sec-two-col">
        <Field label="Submodule (optional)">
          {(control) => (
            <select
              {...control}
              name="submoduleSlug"
              defaultValue={initial?.submoduleSlug ?? ""}
            >
              <option value="">Project-wide</option>
              {preservedSubmodule === null ? null : (
                <option value={preservedSubmodule.slug}>
                  {preservedSubmodule.name}
                </option>
              )}
              {submodules.map((sub) => (
                <option key={sub.slug} value={sub.slug}>
                  {sub.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Tags" hint="Comma-separated">
          {(control) => (
            <input
              {...control}
              name="tags"
              defaultValue={(initial?.tags ?? []).join(", ")}
              placeholder="auth, false-positive, tailscale"
            />
          )}
        </Field>
      </div>
      <Field label="Body (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="body"
            required
            rows={5}
            defaultValue={initial?.body ?? ""}
            placeholder="Explain the security invariant or rationale clearly."
          />
        )}
      </Field>
    </ModalFormDialog>
  );
}

export function ScanFormDialog({
  open,
  onOpenChange,
  actor,
  projectSlug,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly onSaved?: (scan: ScanSummary) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Log security scan"
      description="Record an audit run, targeted review, or PR security pass."
      submitLabel="Log scan"
      pendingLabel="Logging…"
      onSubmitForm={(form) =>
        runSecurityMutation(queryClient, "logScan", {
          actor,
          projectSlug,
          kind: formText(form, "kind") ?? "custom",
          title: formText(form, "title") ?? "",
          commit: formText(form, "commit") ?? null,
          prNumber: parseOptionalInt(formText(form, "prNumber")),
          scope: formText(form, "scope") ?? "",
          summary: formText(form, "summary") ?? "",
        })
      }
      {...(onSaved === undefined ? {} : { onSuccess: onSaved })}
    >
      <div className="sec-two-col">
        <Field label="Kind">
          {(control) => (
            <select {...control} name="kind" defaultValue="targeted">
              <option value="full">Full audit</option>
              <option value="incremental">Incremental</option>
              <option value="pr">PR review</option>
              <option value="targeted">Targeted</option>
              <option value="custom">Custom</option>
            </select>
          )}
        </Field>
        <Field label="Commit (optional)">
          {(control) => (
            <input {...control} name="commit" placeholder="a1b2c3d" />
          )}
        </Field>
      </div>
      <Field label="Title">
        {(control) => (
          <input
            {...control}
            name="title"
            required
            placeholder="Auth boundary verification pass"
          />
        )}
      </Field>
      <div className="sec-two-col">
        <Field label="Scope">
          {(control) => (
            <input
              {...control}
              name="scope"
              placeholder="packages/security, packages/alert-dashboard"
            />
          )}
        </Field>
        <Field label="PR number (optional)">
          {(control) => (
            <input {...control} name="prNumber" type="number" min={1} />
          )}
        </Field>
      </div>
      <Field label="Summary (Markdown)">
        {(control) => (
          <Textarea
            {...control}
            name="summary"
            rows={5}
            placeholder="Key verified areas, findings discovered, and follow-ups."
          />
        )}
      </Field>
    </ModalFormDialog>
  );
}
