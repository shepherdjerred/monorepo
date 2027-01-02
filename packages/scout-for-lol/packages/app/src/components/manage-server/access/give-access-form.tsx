import {
  DiscordAccountIdSchema,
  permissionKey,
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
import { useRef, useState } from "react";
import { DiscordMemberCombobox } from "#src/components/discord-member-combobox.tsx";
import { AccessChoices } from "#src/components/manage-server/access/access-choices.tsx";
import type {
  AccessMember,
  PersonChanges,
} from "#src/components/manage-server/access/person-row.tsx";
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

/** Changes when a different person is picked or what they hold changes. */
function signatureOf(member: AccessMember): string {
  const keys = member.permissions.map((one) => permissionKey(one)).toSorted();
  return `${member.discordUserId} ${keys.join(" ")}`;
}

function union(
  held: readonly Permission[],
  pressed: readonly Permission[],
): Permission[] {
  const keys = new Set(held.map((one) => permissionKey(one)));
  return [...held, ...pressed.filter((one) => !keys.has(permissionKey(one)))];
}

/** Pick a member and what they can manage. */
export function GiveAccessForm(props: {
  guildId: DiscordGuildId;
  perms: PermissionSet;
  /** Who already has access: picking one of them edits what they have. */
  members: readonly AccessMember[];
  canRevoke: boolean;
  pending: boolean;
  savePending: boolean;
  onSave: PersonChanges["onSave"];
  onGive: (
    discordUserId: DiscordAccountId,
    permissions: Permission[],
    done: () => void,
  ) => void;
}) {
  const element = useRef<HTMLFormElement>(null);
  // Whose current access the choices hold, so it is never silently replaced.
  const loaded = useRef<string>(null);
  // The browser remembers that a field was submitted, and would edge the
  // emptied required field in red, so each success starts a new one.
  const [given, setGiven] = useState(0);
  const memberOf = (id: string) =>
    props.members.find((member) => member.discordUserId === id);
  const form = useScoutForm({
    defaultValues: emptyGuildAccessFormValue(),
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: GuildAccessFormSchema },
    onSubmit: ({ value }) => {
      const parsed = GuildAccessFormSchema.parse(value);
      const member = memberOf(parsed.discordUserId);
      // The list may have changed since the person was picked: show what they
      // have now, or drop access they no longer hold, before anything is sent.
      if (
        (member === undefined ? null : signatureOf(member)) !== loaded.current
      ) {
        pick(parsed.discordUserId);
        return;
      }
      const done = () => {
        loaded.current = null;
        form.reset();
        setGiven((count) => count + 1);
      };
      if (member === undefined) {
        props.onGive(
          DiscordAccountIdSchema.parse(parsed.discordUserId),
          parsed.permissions,
          done,
        );
        return;
      }
      props.onSave(member.discordUserId, parsed.permissions, done);
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(element.current);
    },
  });
  const chosen = useSelector(form.store, (state) => state.values.permissions);
  const picked = useSelector(form.store, (state) => state.values.discordUserId);
  const member = memberOf(picked);

  /** Put a member's access in the choices, keeping any already pressed. */
  function adopt(current: AccessMember) {
    const fresh = loaded.current === null;
    form.setFieldValue("permissions", (pressed) =>
      fresh ? union(current.permissions, pressed) : current.permissions,
    );
    loaded.current = signatureOf(current);
  }

  /** Picking someone with access loads it; picking anyone else drops it. */
  function pick(id: string) {
    const current = memberOf(id);
    if (current !== undefined) {
      if (loaded.current !== signatureOf(current)) adopt(current);
    } else if (loaded.current !== null) {
      loaded.current = null;
      form.setFieldValue("permissions", []);
    }
  }

  const saving = member !== undefined;
  const busy = props.pending || props.savePending;
  return (
    <ManageSection title="Give access">
      <form.AppForm>
        <form
          ref={element}
          aria-label="Give access"
          aria-busy={busy}
          className="scout-friendly grid gap-4"
          onSubmit={(event) => {
            handleFormSubmit(event, () => form.handleSubmit());
          }}
        >
          <fieldset
            disabled={busy}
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
                      key={given}
                      id={NEW_MEMBER_ID}
                      name={field.name}
                      guildId={props.guildId}
                      value={field.state.value}
                      onChange={(id) => {
                        field.handleChange(id);
                        pick(id);
                      }}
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
                    locked={
                      member === undefined || props.canRevoke
                        ? []
                        : member.permissions
                    }
                  />
                </div>
              )}
            </form.AppField>
          </fieldset>
          <button
            type="submit"
            className={`${chipVariants({ variant: "go" })} justify-self-end`}
            disabled={busy || chosen.length === 0}
          >
            {saving
              ? props.savePending
                ? "Saving…"
                : "Save"
              : props.pending
                ? "Giving…"
                : "Give access"}
          </button>
          <FormPendingStatus pending={busy}>
            {saving ? "Saving access…" : "Granting member access…"}
          </FormPendingStatus>
        </form>
      </form.AppForm>
    </ManageSection>
  );
}
