import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  Field,
  Fieldset,
} from "@shepherdjerred/console-ui";
import { useState, type SyntheticEvent } from "react";
import {
  DEFAULT_RETENTION_MAX_EVENTS,
  ProjectSlugSchema,
  type CreateProjectInput,
} from "#shared/contract.ts";

const FORM_ID = "new-project-form";

export function NewProjectDialog({
  open,
  isSubmitting,
  errorMessage,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly isSubmitting: boolean;
  readonly errorMessage: string | null;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSubmit: (input: CreateProjectInput) => void;
}): React.JSX.Element {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [retention, setRetention] = useState(
    String(DEFAULT_RETENTION_MAX_EVENTS),
  );
  const [alertOnNewIssue, setAlertOnNewIssue] = useState(true);
  const [alertOnRegression, setAlertOnRegression] = useState(true);
  const [validationError, setValidationError] = useState<string | undefined>(
    undefined,
  );

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setValidationError("Enter a project name.");
      return;
    }
    const trimmedSlug = slug.trim();
    if (trimmedSlug.length > 0) {
      const parsedSlug = ProjectSlugSchema.safeParse(trimmedSlug);
      if (!parsedSlug.success) {
        setValidationError(
          "Slug must use lowercase letters, digits, hyphens, or underscores.",
        );
        return;
      }
    }
    const parsedRetention = Number.parseInt(retention, 10);
    const boundedRetention =
      Number.isFinite(parsedRetention) &&
      parsedRetention >= 1 &&
      parsedRetention <= 1000
        ? parsedRetention
        : DEFAULT_RETENTION_MAX_EVENTS;

    setValidationError(undefined);
    onSubmit({
      name: trimmedName,
      ...(trimmedSlug.length > 0 ? { slug: trimmedSlug } : {}),
      alertOnNewIssue,
      alertOnRegression,
      retentionMaxEvents: boundedRetention,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New project"
      description="Generates a Sentry-compatible public DSN on logging.sjer.red."
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={isSubmitting}
          >
            {isSubmitting ? "Creating…" : "Create project"}
          </Button>
        </>
      }
    >
      {errorMessage === null ? null : (
        <Banner severity="error" role="alert">
          {errorMessage}
        </Banner>
      )}
      <form id={FORM_ID} className="er-form" onSubmit={handleSubmit}>
        <Field
          label="Project name"
          {...(validationError === undefined ? {} : { error: validationError })}
        >
          {(control) => (
            <input
              {...control}
              type="text"
              value={name}
              placeholder="Scout Web"
              maxLength={255}
              onChange={(event) => {
                setName(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <Field
          label="Slug (optional)"
          hint="Lowercase letters, digits, hyphens, underscores"
        >
          {(control) => (
            <input
              {...control}
              type="text"
              className={`${control.className} ui-mono`}
              value={slug}
              placeholder="scout-web"
              maxLength={50}
              onChange={(event) => {
                setSlug(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <Field label="Max retained events per issue">
          {(control) => (
            <input
              {...control}
              type="number"
              min={1}
              max={1000}
              value={retention}
              onChange={(event) => {
                setRetention(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <Fieldset legend="Alerts">
          <Checkbox
            label="Alert on new issue"
            checked={alertOnNewIssue}
            onCheckedChange={setAlertOnNewIssue}
          />
          <Checkbox
            label="Alert on regression"
            checked={alertOnRegression}
            onCheckedChange={setAlertOnRegression}
          />
        </Fieldset>
      </form>
    </Dialog>
  );
}
