import type {
  DiscordAccountId,
  DiscordGuildId,
  Permission,
} from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { TWO_COLUMNS } from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import {
  GiveAccessForm,
  NEW_MEMBER_ID,
} from "#src/components/manage-server/access/give-access-form.tsx";
import {
  PersonRow,
  type AccessMember,
  type PersonChanges,
} from "#src/components/manage-server/access/person-row.tsx";
import {
  ChangeNotice,
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import { ServerPageTitle } from "#src/components/manage-server/server-page-title.tsx";

export type AccessViewProps = PersonChanges & {
  guildId: DiscordGuildId;
  members: readonly AccessMember[];
  viewerId: string | undefined;
  /** The viewer's name, when Discord already gives them everything. */
  adminName: string | undefined;
  error: string | null;
  givePending: boolean;
  onGive: (
    discordUserId: DiscordAccountId,
    permissions: Permission[],
    done: () => void,
  ) => void;
};

function headline(count: number): string {
  if (count === 0) return "Nobody has been given access.";
  return count === 1
    ? "1 person has been given access."
    : `${count.toString()} people have been given access.`;
}

/** Who can manage a server, and giving someone new the same. */
export function AccessView(props: AccessViewProps) {
  const { members, adminName } = props;
  const listed = members.some(
    (member) => member.discordUserId === props.viewerId,
  );
  const showAdmin = !listed && adminName !== undefined;
  const people = (
    <div className="grid min-w-0 gap-4">
      <ManageSection title="People">
        {!showAdmin && members.length === 0 ? (
          <NothingYet>Discord admins only.</NothingYet>
        ) : (
          <RowList aria-label="People">
            {showAdmin ? (
              <SentenceRow
                key="you"
                leading={<PersonInitial name={adminName} you />}
                sentence={
                  <b className="[overflow-wrap:anywhere]">{adminName}</b>
                }
                detail="Discord admin"
              />
            ) : null}
            {members.map((member) => (
              <PersonRow
                key={member.discordUserId}
                {...props}
                member={member}
                you={member.discordUserId === props.viewerId}
              />
            ))}
          </RowList>
        )}
      </ManageSection>
      <ManageSection title="Everyone else">
        <p className="m-0 font-display text-2xl leading-snug">
          Can see players, competitions, reports and custom games.
        </p>
        <p className="m-0 text-scout-subtle">
          Discord admins can manage everything.
        </p>
      </ManageSection>
    </div>
  );
  return (
    <FriendlyPage>
      <ServerPageTitle
        guildId={props.guildId}
        title="Access"
        facts={headline(members.length)}
        actions={
          props.canGrant ? (
            <Chip
              variant="go"
              onClick={() => {
                document
                  .querySelector<HTMLElement>(`#${NEW_MEMBER_ID}`)
                  ?.focus();
              }}
            >
              Give access
            </Chip>
          ) : undefined
        }
      />
      <ChangeNotice message={null} error={props.error} />
      {props.canGrant ? (
        <div className={TWO_COLUMNS}>
          {people}
          <GiveAccessForm
            guildId={props.guildId}
            perms={props.perms}
            members={members}
            canRevoke={props.canRevoke}
            pending={props.givePending}
            savePending={props.savePending}
            onSave={props.onSave}
            onGive={props.onGive}
          />
        </div>
      ) : (
        people
      )}
    </FriendlyPage>
  );
}
