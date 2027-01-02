import {
  type DiscordGuildId,
  type DiscordAccountId,
  type CompetitionId,
  type CompetitionStatus,
  type CompetitionVisibility,
  participantStatusToString,
  ParticipantStatusSchema,
  PlayerIdSchema,
} from "@scout-for-lol/data";
import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { formatDate } from "#src/lib/format/format.ts";
import { useDiscordNames } from "#src/hooks/use-discord-names.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { DiscordUser } from "#src/components/discord-user.tsx";
import { DiscordMemberCombobox } from "#src/components/discord-member-combobox.tsx";
import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import {
  fieldErrorMessage,
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { DiscordUserFormSchema } from "#src/lib/form-schemas.ts";
type Participant = {
  id: number;
  playerId: number;
  alias: string;
  discordId: DiscordAccountId | null;
  status: string;
  invitedBy: string | null;
  invitedAt: Date | string | null;
  joinedAt: Date | string | null;
  leftAt: Date | string | null;
};

function statusLabel(status: string): string {
  const result = ParticipantStatusSchema.safeParse(status);
  return result.success ? participantStatusToString(result.data) : status;
}

function InviteMemberField(props: {
  guildId: DiscordGuildId;
  name: string;
  value: string;
  onChange: (discordUserId: string) => void;
  disabled: boolean;
  error: string | undefined;
}) {
  return (
    <Field className="min-w-0 flex-1">
      <Label htmlFor="competition-invite-member">Member</Label>
      <DiscordMemberCombobox
        id="competition-invite-member"
        name={props.name}
        guildId={props.guildId}
        value={props.value}
        onChange={props.onChange}
        disabled={props.disabled}
        placeholder="Search members to invite"
        required
        {...(props.error === undefined
          ? {}
          : {
              ariaInvalid: true,
              ariaDescribedBy: "competition-invite-error",
            })}
      />
      {props.error === undefined ? null : (
        <FieldError id="competition-invite-error">{props.error}</FieldError>
      )}
    </Field>
  );
}

export function CompetitionParticipantsPanel(props: {
  guildId: DiscordGuildId;
  competitionId: CompetitionId;
  status: CompetitionStatus;
  visibility: CompetitionVisibility;
  maxParticipants: number;
  participants: Participant[];
  onChanged: () => void;
}) {
  const { guildId, competitionId, status, visibility, participants } = props;
  const trpc = useTRPC();
  const { perms } = usePermissions(guildId);
  const inviteFormElement = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  // The browser remembers that a field was submitted, and would edge the
  // emptied required field in red, so each success starts a new one.
  const [invited, setInvited] = useState(0);
  const names = useDiscordNames(participants.map((p) => p.discordId));

  const locked = status === "ENDED" || status === "CANCELLED";

  const inviteMutation = useMutation(
    trpc.competition.invite.mutationOptions({
      meta: analyticsMeta("competition_participant_invited"),
      onSuccess: () => {
        inviteForm.reset();
        setInvited((count) => count + 1);
        setError(null);
        props.onChanged();
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  const addAllMutation = useMutation(
    trpc.competition.addAllMembers.mutationOptions({
      meta: analyticsMeta("competition_members_added_all"),
      onSuccess: () => {
        setError(null);
        props.onChanged();
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  const removeMutation = useMutation(
    trpc.competition.removeParticipant.mutationOptions({
      meta: analyticsMeta("competition_participant_removed"),
      onSuccess: () => {
        setError(null);
        props.onChanged();
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const inviteForm = useScoutForm({
    defaultValues: { discordUserId: "" },
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: DiscordUserFormSchema },
    onSubmit: ({ value }) => {
      inviteMutation.mutate({
        guildId,
        competitionId,
        discordUserId: DiscordUserFormSchema.parse(value).discordUserId,
      });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(inviteFormElement.current);
    },
  });

  const inGame = participants.filter((entry) => entry.status !== "LEFT");
  return (
    <div className="scout-friendly grid min-w-0 gap-4">
      <p className="m-0 text-scout-subtle">
        {inGame.length} of {props.maxParticipants} players
      </p>
      {!locked && perms.can("competitions", "invite") && (
        <div className="grid gap-3">
          {visibility === "SERVER_WIDE" ? (
            <p className="m-0 font-semibold">Everyone tracked is in.</p>
          ) : (
            <inviteForm.AppForm>
              <form
                ref={inviteFormElement}
                className="flex flex-wrap items-end gap-2"
                aria-busy={inviteMutation.isPending}
                onSubmit={(event) => {
                  handleFormSubmit(event, () => inviteForm.handleSubmit());
                }}
              >
                <inviteForm.AppField name="discordUserId">
                  {(field) => {
                    const fieldError = field.state.meta.isTouched
                      ? fieldErrorMessage(field.state.meta.errors)
                      : undefined;
                    return (
                      <InviteMemberField
                        key={invited}
                        guildId={guildId}
                        name={field.name}
                        value={field.state.value}
                        onChange={field.handleChange}
                        disabled={inviteMutation.isPending}
                        error={fieldError}
                      />
                    );
                  }}
                </inviteForm.AppField>
                <Chip
                  type="submit"
                  variant="go"
                  disabled={inviteMutation.isPending}
                >
                  {inviteMutation.isPending ? "Inviting…" : "Invite"}
                </Chip>
                <FormPendingStatus pending={inviteMutation.isPending}>
                  Sending competition invitation…
                </FormPendingStatus>
              </form>
            </inviteForm.AppForm>
          )}
          <Chip
            variant="ghost"
            className="justify-self-start"
            disabled={addAllMutation.isPending}
            onClick={() => {
              if (
                !globalThis.confirm(
                  "Add every server member with a linked account to this competition?",
                )
              ) {
                return;
              }
              addAllMutation.mutate({ guildId, competitionId });
            }}
          >
            {addAllMutation.isPending ? "Adding…" : "Add all members"}
          </Chip>
        </div>
      )}

      {error !== null && (
        <p role="alert" className="m-0 text-scout-danger">
          {error}
        </p>
      )}

      {participants.length === 0 ? (
        <p className="m-0 text-scout-subtle">Nobody has joined yet.</p>
      ) : (
        <RowList aria-label="Players">
          {participants.map((participant) => (
            <SentenceRow
              key={participant.id}
              size="s"
              leading={<PersonInitial name={participant.alias} size="s" />}
              sentence={
                <b className="[overflow-wrap:anywhere]">{participant.alias}</b>
              }
              detail={
                <>
                  {statusLabel(participant.status)}
                  {participant.joinedAt === null
                    ? null
                    : ` ${formatDate(participant.joinedAt)}`}
                  {participant.discordId === null ? null : (
                    <>
                      {" · "}
                      <DiscordUser
                        id={participant.discordId}
                        name={names.resolve(participant.discordId)}
                        className="text-xs text-scout-subtle"
                      />
                    </>
                  )}
                </>
              }
              trailing={
                !locked && perms.can("competitions", "invite") ? (
                  <Chip
                    variant="ghost"
                    aria-label={`Remove ${participant.alias}`}
                    disabled={removeMutation.isPending}
                    onClick={() => {
                      if (
                        !globalThis.confirm(
                          `Remove ${participant.alias} from this competition?`,
                        )
                      ) {
                        return;
                      }
                      removeMutation.mutate({
                        guildId,
                        competitionId,
                        playerId: PlayerIdSchema.parse(participant.playerId),
                      });
                    }}
                  >
                    Remove
                  </Chip>
                ) : undefined
              }
            />
          ))}
        </RowList>
      )}
    </div>
  );
}
