import { useState } from "react";
import { useForm } from "@tanstack/react-form";
import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  Field,
  fieldErrorMessage,
  InputAddon,
} from "@shepherdjerred/console-ui";
import {
  normalizeShortSlug,
  UpsertManualLinkInputSchema,
  type DynamicLinkKind,
  type LinkItem,
} from "#shared/contract.ts";
import { describeDynamicKind } from "./directory-sections.tsx";
import { errorMessage } from "./trpc.ts";

export type FormMode =
  | { kind: "create" }
  | { kind: "edit"; short: string }
  | {
      kind: "override";
      short: string;
      dynamicKind: DynamicLinkKind;
      previousTargetUrl: string;
    };

/** One opening of the form: a fresh object each time resets its fields. */
export type LinkFormRequest = {
  readonly mode: FormMode;
  readonly short: string;
  readonly target: string;
};

const FORM_ID = "link-form";

function describeFormHeading(mode: FormMode): string {
  switch (mode.kind) {
    case "create": {
      return "New link";
    }
    case "edit": {
      return `Edit go/${mode.short}`;
    }
    case "override": {
      return `Override go/${mode.short}`;
    }
  }
}

export function MissingSlugBanner({
  slug,
  writesEnabled,
  onCreate,
  onDismiss,
}: {
  slug: string;
  writesEnabled: boolean;
  onCreate: () => void;
  onDismiss: () => void;
}) {
  return (
    <Banner
      severity="info"
      label="Not found"
      role="status"
      actions={
        <>
          {writesEnabled && (
            <Button variant="primary" onClick={onCreate}>
              Create go/{slug}
            </Button>
          )}
          <Button onClick={onDismiss}>Dismiss</Button>
        </>
      }
    >
      <code className="ui-mono">go/{slug}</code> does not exist yet.
    </Banner>
  );
}

export function DeleteConfirmDialog({
  item,
  isDeleting,
  onConfirm,
  onClose,
}: {
  item: LinkItem | null;
  isDeleting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      size="sm"
      open={item !== null}
      onOpenChange={(open) => {
        if (!open && !isDeleting) onClose();
      }}
      title={item === null ? "Delete link" : `Delete go/${item.short}?`}
      description={
        item === null ? undefined : (
          <>
            It currently points to{" "}
            <span className="ui-mono">{item.targetUrl}</span>.
          </>
        )
      }
      actions={
        <>
          <DialogClose render={<Button disabled={isDeleting} />} nativeButton>
            Cancel
          </DialogClose>
          <Button variant="danger" disabled={isDeleting} onClick={onConfirm}>
            {isDeleting ? "Deleting…" : "Delete"}
          </Button>
        </>
      }
    />
  );
}

type LinkFormValues = { short: string; targetUrl: string };

/**
 * The fields on TanStack Form, validated by the contract's Zod schema (which
 * wraps `validateShortSlug` and `validateTargetUrl`). It mounts while the
 * dialog is open, so every opening starts from the request's values.
 */
function LinkForm({
  request,
  writesEnabled,
  submitError,
  onChange,
  onSubmit,
}: {
  request: LinkFormRequest;
  writesEnabled: boolean;
  submitError: string | null;
  onChange: () => void;
  onSubmit: (values: LinkFormValues) => Promise<void>;
}) {
  const { mode } = request;
  const focusShort = mode.kind === "create" && request.short === "";
  const form = useForm({
    defaultValues: { short: request.short, targetUrl: request.target },
    validators: {
      onChange: UpsertManualLinkInputSchema,
      onSubmit: UpsertManualLinkInputSchema,
    },
    onSubmit: async ({ value }) => {
      await onSubmit(value);
    },
    onSubmitInvalid: () => {
      const invalid = document.querySelector<HTMLElement>(
        `#${FORM_ID} [aria-invalid="true"]`,
      );
      invalid?.focus();
    },
  });

  return (
    <form
      id={FORM_ID}
      method="post"
      action="/api/links"
      className="golink-form"
      noValidate
      onChange={onChange}
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="short">
        {(field) => {
          const error = fieldErrorMessage(field.state.meta);
          return (
            <Field
              label="Shortlink name"
              {...(error === undefined
                ? {
                    hint: "1–64 letters, numbers, dots, hyphens, or underscores.",
                  }
                : {})}
              error={error}
            >
              {(control) => (
                <InputAddon
                  {...control}
                  prefix="go/"
                  name={field.name}
                  type="text"
                  className="ui-mono"
                  required
                  maxLength={64}
                  placeholder="grafana"
                  value={field.state.value}
                  disabled={!writesEnabled}
                  readOnly={mode.kind !== "create"}
                  autoFocus={focusShort}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="next"
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                  }}
                />
              )}
            </Field>
          );
        }}
      </form.Field>
      <form.Field name="targetUrl">
        {(field) => {
          const error = fieldErrorMessage(field.state.meta);
          return (
            <Field
              label="Destination URL"
              {...(error === undefined
                ? { hint: "Full https:// or http:// address." }
                : {})}
              error={error}
            >
              {(control) => (
                <input
                  {...control}
                  name={field.name}
                  type="url"
                  required
                  placeholder="https://grafana.tailnet-1a49.ts.net"
                  value={field.state.value}
                  disabled={!writesEnabled}
                  autoFocus={!focusShort}
                  autoComplete="url"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="done"
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                  }}
                />
              )}
            </Field>
          );
        }}
      </form.Field>
      {submitError !== null && (
        <Banner severity="error" role="alert">
          {submitError}
        </Banner>
      )}
    </form>
  );
}

export function LinkFormDialog({
  request,
  writesEnabled,
  onSave,
  onClose,
}: {
  request: LinkFormRequest | null;
  writesEnabled: boolean;
  /** Rejects with the failure to show in the dialog. */
  onSave: (short: string, targetUrl: string) => Promise<void>;
  onClose: () => void;
}) {
  const [submission, setSubmission] = useState<{
    readonly forRequest: LinkFormRequest | null;
    readonly isSubmitting: boolean;
    readonly error: string | null;
  } | null>(null);

  const activeSubmission =
    submission?.forRequest === request ? submission : null;
  const isSubmitting = activeSubmission?.isSubmitting ?? false;
  const submitError = activeSubmission?.error ?? null;

  const mode = request?.mode ?? { kind: "create" };

  const save = async (values: LinkFormValues): Promise<void> => {
    if (isSubmitting || !writesEnabled) return;
    setSubmission({ forRequest: request, isSubmitting: true, error: null });
    try {
      await onSave(normalizeShortSlug(values.short), values.targetUrl.trim());
    } catch (error) {
      const message = errorMessage(error, "Unable to save shortlink.");
      setSubmission((previous) =>
        previous?.forRequest === request
          ? { forRequest: request, isSubmitting: false, error: message }
          : previous,
      );
    }
  };

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
      title={describeFormHeading(mode)}
      description={
        mode.kind === "override" ? (
          <>
            Currently resolves via{" "}
            <strong>{describeDynamicKind(mode.dynamicKind)}</strong> to{" "}
            <span className="ui-mono">{mode.previousTargetUrl}</span>. A manual
            link takes precedence.
          </>
        ) : undefined
      }
      actions={
        <>
          <DialogClose render={<Button disabled={isSubmitting} />} nativeButton>
            Cancel
          </DialogClose>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={!writesEnabled || isSubmitting}
          >
            {isSubmitting ? "Saving…" : "Save link"}
          </Button>
        </>
      }
    >
      {request === null ? null : (
        <LinkForm
          request={request}
          writesEnabled={writesEnabled}
          submitError={submitError}
          onChange={() => {
            setSubmission((previous) =>
              previous?.forRequest === request
                ? { ...previous, error: null }
                : previous,
            );
          }}
          onSubmit={save}
        />
      )}
    </Dialog>
  );
}
