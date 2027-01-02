import { useId, useState } from "react";
import { useForm } from "@tanstack/react-form";
import { z } from "zod";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  Field,
  Fieldset,
  fieldErrorMessage,
} from "@shepherdjerred/console-ui";
import type {
  CategorySummary,
  CreateUserFeedBody,
  FeedHealthItem,
  UpdateUserFeedBody,
} from "@shepherdjerred/feeds/shared/contract.ts";
import {
  USER_FEED_FIELDS,
  draftFromFeed,
  emptyUserFeedDraft,
  toCreateUserFeedBody,
  toUpdateUserFeedBody,
  userFeedSchema,
  type UserFeedDraft,
} from "./model.ts";

export type UserFeedDialogState =
  | { readonly kind: "closed" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly feed: FeedHealthItem };

export type UserFeedDialogProps = {
  readonly state: UserFeedDialogState;
  readonly categories: readonly CategorySummary[];
  /** The element that had focus before the dialog opened. */
  readonly onClose: () => void;
  readonly onCreate: (body: CreateUserFeedBody) => Promise<void>;
  readonly onUpdate: (id: number, body: UpdateUserFeedBody) => Promise<void>;
};

const FORM_ID = "user-feed-form";

export type UserFeedFormProps = {
  /** The feed being edited; undefined while creating. */
  readonly editingFeed: FeedHealthItem | undefined;
  readonly userCategories: readonly CategorySummary[];
  readonly submitError: string | undefined;
  readonly onChange: () => void;
  readonly onSubmit: (draft: UserFeedDraft) => Promise<void>;
};

function focusFirstInvalid(
  form: HTMLFormElement | null,
  invalid: ReadonlySet<string>,
): void {
  if (form === null) return;
  for (const field of USER_FEED_FIELDS) {
    if (invalid.has(field)) {
      const element = form.elements.namedItem(field);
      if (element instanceof HTMLElement) element.focus();
      return;
    }
  }
}

/**
 * The add/edit fields on TanStack Form with the Zod schema of `model.ts`.
 * It never receives a stored URL, so secret tokens do not round-trip
 * through the DOM.
 */
export function UserFeedForm({
  editingFeed,
  userCategories,
  submitError,
  onChange,
  onSubmit,
}: UserFeedFormProps): React.JSX.Element {
  const categoryListId = useId();
  const isCreate = editingFeed === undefined;
  const schema = userFeedSchema(isCreate ? "create" : "edit");
  const form = useForm({
    defaultValues: isCreate ? emptyUserFeedDraft() : draftFromFeed(editingFeed),
    validators: { onChange: schema, onSubmit: schema },
    onSubmit: async ({ value }) => {
      await onSubmit(value);
    },
    onSubmitInvalid: ({ formApi }) => {
      const invalid = new Set(
        Object.entries(formApi.state.fieldMeta).flatMap(([name, meta]) =>
          meta !== undefined && meta.errors.length > 0 ? [name] : [],
        ),
      );
      focusFirstInvalid(
        document.querySelector<HTMLFormElement>(`#${FORM_ID}`),
        invalid,
      );
    },
  });

  return (
    <form
      id={FORM_ID}
      method="POST"
      action={
        editingFeed === undefined
          ? "/api/v1/feeds"
          : `/api/v1/feeds/${String(editingFeed.id)}`
      }
      className="fd-form"
      noValidate
      onChange={onChange}
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="url">
        {(field) => (
          <Field
            label={isCreate ? "Feed URL (required)" : "Replacement feed URL"}
            hint={
              isCreate
                ? "Atom or RSS URL, including private token URLs."
                : `Stored endpoint: ${editingFeed.displayUrl}`
            }
            error={fieldErrorMessage(field.state.meta)}
          >
            {(control) => (
              <input
                {...control}
                type="url"
                name={field.name}
                value={field.state.value}
                required={isCreate}
                autoFocus={isCreate}
                placeholder={
                  isCreate
                    ? "https://example.com/feed.xml"
                    : "Leave blank to keep stored URL"
                }
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
              />
            )}
          </Field>
        )}
      </form.Field>
      <form.Field name="title">
        {(field) => (
          <Field
            label={isCreate ? "Title (optional)" : "Title (required)"}
            {...(isCreate
              ? { hint: "Defaults to the discovered feed title when blank." }
              : {})}
            error={fieldErrorMessage(field.state.meta)}
          >
            {(control) => (
              <input
                {...control}
                type="text"
                name={field.name}
                value={field.state.value}
                maxLength={200}
                required={!isCreate}
                autoFocus={!isCreate}
                autoComplete="off"
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
              />
            )}
          </Field>
        )}
      </form.Field>
      <form.Field name="category">
        {(field) => (
          <Field
            label="Category (required)"
            hint="User-owned category label (managed categories are reserved for code)."
            error={fieldErrorMessage(field.state.meta)}
          >
            {(control) => (
              <input
                {...control}
                type="text"
                name={field.name}
                value={field.state.value}
                maxLength={100}
                required
                list={userCategories.length > 0 ? categoryListId : undefined}
                autoComplete="off"
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
              />
            )}
          </Field>
        )}
      </form.Field>
      {userCategories.length > 0 ? (
        <datalist id={categoryListId}>
          {userCategories.map((category) => (
            <option key={category.id} value={category.label} />
          ))}
        </datalist>
      ) : null}
      <form.Field name="htmlUrl">
        {(field) => (
          <Field
            label="Site URL (optional)"
            error={fieldErrorMessage(field.state.meta)}
          >
            {(control) => (
              <input
                {...control}
                type="url"
                name={field.name}
                value={field.state.value}
                placeholder="https://example.com"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                }}
              />
            )}
          </Field>
        )}
      </form.Field>
      <Fieldset legend="Filtering & auto-read">
        <form.Field name="autoReadPattern">
          {(field) => (
            <Field
              label="Title auto-read regex (optional)"
              hint="Matching entries arrive marked read automatically."
              error={fieldErrorMessage(field.state.meta)}
            >
              {(control) => (
                <input
                  {...control}
                  className={`${control.className} ui-mono`}
                  type="text"
                  name={field.name}
                  value={field.state.value}
                  placeholder={String.raw`e.g. \b(alpha|beta|rc)\b`}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                  }}
                />
              )}
            </Field>
          )}
        </form.Field>
        <form.Field name="autoReadFlags">
          {(field) => (
            <Checkbox
              name="autoReadCaseInsensitive"
              label="Case-insensitive (`i`)"
              checked={field.state.value === "i"}
              onCheckedChange={(checked) => {
                field.handleChange(checked ? "i" : "");
              }}
            />
          )}
        </form.Field>
        <form.Field name="autoReadNegate">
          {(field) => (
            <Checkbox
              name="autoReadNegate"
              label="Auto-read titles that do NOT match pattern"
              checked={field.state.value}
              onCheckedChange={(checked) => {
                field.handleChange(checked);
              }}
            />
          )}
        </form.Field>
        <form.Field name="hidden">
          {(field) => (
            <Checkbox
              name="hidden"
              label="Hide feed from default unread stream"
              checked={field.state.value}
              onCheckedChange={(checked) => {
                field.handleChange(checked);
              }}
            />
          )}
        </form.Field>
      </Fieldset>
      {submitError === undefined ? null : (
        <p role="alert" className="ui-field-error">
          {submitError}
        </p>
      )}
    </form>
  );
}

export function UserFeedDialog({
  state,
  categories,
  onClose,
  onCreate,
  onUpdate,
}: UserFeedDialogProps): React.JSX.Element {
  const editingFeed = state.kind === "edit" ? state.feed : undefined;
  const [submission, setSubmission] = useState<{
    readonly forState: UserFeedDialogState;
    readonly isSaving: boolean;
    readonly error: string | undefined;
  } | null>(null);

  const activeSubmission = submission?.forState === state ? submission : null;
  const isSaving = activeSubmission?.isSaving ?? false;
  const submitError = activeSubmission?.error;

  async function save(draft: UserFeedDraft): Promise<void> {
    if (isSaving) return;
    setSubmission({ forState: state, isSaving: true, error: undefined });
    try {
      await (editingFeed === undefined
        ? onCreate(toCreateUserFeedBody(draft))
        : onUpdate(editingFeed.id, toUpdateUserFeedBody(draft)));
      onClose();
    } catch (error: unknown) {
      const parsed = z.object({ message: z.string() }).safeParse(error);
      const message = parsed.success ? parsed.data.message : "Save failed.";
      setSubmission((previous) =>
        previous?.forState === state
          ? { forState: state, isSaving: false, error: message }
          : previous,
      );
    } finally {
      setSubmission((previous) =>
        previous?.forState === state
          ? { ...previous, isSaving: false }
          : previous,
      );
    }
  }

  const submitLabel = isSaving
    ? "Saving…"
    : editingFeed === undefined
      ? "Add feed"
      : "Save changes";

  return (
    <Dialog
      open={state.kind !== "closed"}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={editingFeed === undefined ? "Add user feed" : "Edit user feed"}
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={isSaving}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <UserFeedForm
        editingFeed={editingFeed}
        userCategories={categories.filter((category) => !category.managed)}
        submitError={submitError}
        onChange={() => {
          setSubmission((previous) =>
            previous?.forState === state
              ? { ...previous, error: undefined }
              : previous,
          );
        }}
        onSubmit={save}
      />
    </Dialog>
  );
}
