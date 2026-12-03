import { useState } from "react";
import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  Field,
  InputAddon,
} from "@shepherdjerred/console-ui";
import {
  normalizeShortSlug,
  validateShortSlug,
  validateTargetUrl,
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
  const [short, setShort] = useState("");
  const [target, setTarget] = useState("");
  const [touched, setTouched] = useState({ short: false, target: false });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // A new opening starts clean: adjust during render, not in an effect.
  const [seen, setSeen] = useState<LinkFormRequest | null>(null);
  if (seen !== request) {
    setSeen(request);
    if (request !== null) {
      setShort(request.short);
      setTarget(request.target);
      setTouched({ short: false, target: false });
      setIsSubmitting(false);
      setSubmitError(null);
    }
  }

  const mode = request?.mode ?? { kind: "create" };
  const focusShort = mode.kind === "create" && request?.short === "";
  const shortError = touched.short ? validateShortSlug(short) : null;
  const targetError = touched.target ? validateTargetUrl(target) : null;

  const submit = async (): Promise<void> => {
    if (isSubmitting || !writesEnabled) return;
    setTouched({ short: true, target: true });
    if (validateShortSlug(short) !== null) {
      document.querySelector<HTMLElement>("#link-short")?.focus();
      return;
    }
    if (validateTargetUrl(target) !== null) {
      document.querySelector<HTMLElement>("#link-target")?.focus();
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onSave(normalizeShortSlug(short), target.trim());
    } catch (error) {
      setSubmitError(errorMessage(error, "Unable to save shortlink."));
      setIsSubmitting(false);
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
      <form
        id={FORM_ID}
        method="post"
        action="/api/links"
        className="golink-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field
          label="Shortlink name"
          id="link-short"
          hint="1–64 letters, numbers, dots, hyphens, or underscores."
          error={shortError ?? undefined}
        >
          {(control) => (
            <InputAddon
              {...control}
              prefix="go/"
              name="short"
              type="text"
              className="ui-mono"
              required
              maxLength={64}
              placeholder="grafana"
              value={short}
              disabled={!writesEnabled}
              readOnly={mode.kind !== "create"}
              autoFocus={focusShort}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              onChange={(event) => {
                setShort(event.target.value);
              }}
              onBlur={() => {
                setTouched((previous) => ({ ...previous, short: true }));
              }}
            />
          )}
        </Field>
        <Field
          label="Destination URL"
          id="link-target"
          hint="Full https:// or http:// address."
          error={targetError ?? undefined}
        >
          {(control) => (
            <input
              {...control}
              name="targetUrl"
              type="url"
              required
              placeholder="https://grafana.tailnet-1a49.ts.net"
              value={target}
              disabled={!writesEnabled}
              autoFocus={!focusShort}
              autoComplete="url"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              onChange={(event) => {
                setTarget(event.target.value);
              }}
              onBlur={() => {
                setTouched((previous) => ({ ...previous, target: true }));
              }}
            />
          )}
        </Field>
        {submitError !== null && (
          <Banner severity="error" role="alert">
            {submitError}
          </Banner>
        )}
      </form>
    </Dialog>
  );
}
