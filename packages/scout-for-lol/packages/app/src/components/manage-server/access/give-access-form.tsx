import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  type DiscordGuildId,
  type Permission,
  type PermissionSet,
} from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { useSelector } from "@tanstack/react-form";
import { useRef } from "react";
import { DiscordMemberCombobox } from "#src/components/discord-member-combobox.tsx";
import { AccessChoices } from "#src/components/manage-server/access/access-choices.tsx";
import { ManageSection } from "#src/components/manage-server/manage-section.tsx";
import {
  fieldErrorMessage,
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import {
  emptyGuildAccessFormValue,
  GuildAccessFormSchema,
} from "#src/lib/form-schemas.ts";

export const NEW_MEMBER_ID = "new-access-member";

/** Pick a member and what they can manage. */
export function GiveAccessForm(props: {
  guildId: DiscordGuildId;
  perms: PermissionSet;
  pending: boolean;
  onGive: (
    discordUserId: DiscordAccountId,
    permissions: Permission[],
    done: () => void,
  ) => void;
}) {
  const element = useRef<HTMLFormElement>(null);
  const form = useScoutForm({
    defaultValues: emptyGuildAccessFormValue(),
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: GuildAccessFormSchema },
    onSubmit: ({ value }) => {
      const parsed = GuildAccessFormSchema.parse(value);
      props.onGive(
        DiscordAccountIdSchema.parse(parsed.discordUserId),
        parsed.permissions,
        () => {
          form.reset();
        },
      );
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(element.current);
    },
  });
  const chosen = useSelector(form.store, (state) => state.values.permissions);
  return (
    <ManageSection title="Give access">
      <form.AppForm>
        <form
          ref={element}
          aria-label="Give access"
          aria-busy={props.pending}
          className="scout-friendly grid gap-4"
          onSubmit={(event) => {
            handleFormSubmit(event, () => form.handleSubmit());
          }}
        >
          <fieldset
            disabled={props.pending}
            className="m-0 grid min-w-0 gap-4 border-0 p-0"
          >
            <form.AppField name="discordUserId">
              {(field) => {
                const error = field.state.meta.isTouched
                  ? fieldErrorMessage(field.state.meta.errors)
                  : undefined;
                const errorId = `${NEW_MEMBER_ID}-error`;
                return (
                  <Field>
                    <Label htmlFor={NEW_MEMBER_ID}>Person</Label>
                    <DiscordMemberCombobox
                      id={NEW_MEMBER_ID}
                      name={field.name}
                      guildId={props.guildId}
                      value={field.state.value}
                      onChange={field.handleChange}
                      required
                      {...(error === undefined
                        ? {}
                        : { ariaInvalid: true, ariaDescribedBy: errorId })}
                    />
                    {error === undefined ? null : (
                      <FieldError id={errorId}>{error}</FieldError>
                    )}
                  </Field>
                );
              }}
            </form.AppField>
            <form.AppField name="permissions">
              {(field) => (
                <div className="grid gap-2">
                  <span className="text-sm font-semibold text-scout-subtle">
                    They can manage
                  </span>
                  <AccessChoices
                    idPrefix="new-member-permission"
                    selected={field.state.value}
                    onChange={field.handleChange}
                    perms={props.perms}
                  />
                </div>
              )}
            </form.AppField>
          </fieldset>
          <button
            type="submit"
            className={`${chipVariants({ variant: "go" })} justify-self-end`}
            disabled={props.pending || chosen.length === 0}
          >
            {props.pending ? "Giving…" : "Give access"}
          </button>
          <FormPendingStatus pending={props.pending}>
            Granting member access…
          </FormPendingStatus>
        </form>
      </form.AppForm>
    </ManageSection>
  );
}
