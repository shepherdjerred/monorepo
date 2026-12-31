import type {
  DerivedRole,
  Permission,
  PermissionSet,
} from "@scout-for-lol/data";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useState } from "react";
import { AccessChoices } from "#src/components/manage-server/access/access-choices.tsx";
import { accessLine } from "#src/lib/server/access-areas.ts";

export type AccessMember = {
  discordUserId: string;
  username: string;
  role: DerivedRole;
  permissions: Permission[];
};

export type PersonChanges = {
  perms: PermissionSet;
  canGrant: boolean;
  canRevoke: boolean;
  savePending: boolean;
  removePending: boolean;
  onSave: (
    discordUserId: string,
    permissions: Permission[],
    done: () => void,
  ) => void;
  onRemove: (discordUserId: string) => void;
};

/** The safe answer takes focus when the question appears. */
function focusOnMount(button: HTMLButtonElement | null) {
  button?.focus();
}

function PersonEditor(
  props: PersonChanges & { member: AccessMember; onClose: () => void },
) {
  const { member } = props;
  const [permissions, setPermissions] = useState(member.permissions);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="grid min-w-0 gap-3 px-3 pt-1 pb-3">
      {props.canGrant ? (
        <AccessChoices
          idPrefix={`member-${member.discordUserId}`}
          selected={permissions}
          onChange={setPermissions}
          perms={props.perms}
          locked={props.canRevoke ? [] : member.permissions}
        />
      ) : null}
      {confirming ? (
        <div
          role="alertdialog"
          aria-label={`Remove ${member.username}’s access?`}
          className="flex flex-wrap items-center gap-2"
        >
          <b className="[overflow-wrap:anywhere]">
            Remove {member.username}’s access?
          </b>
          <button
            type="button"
            className={`${chipVariants({ variant: "ghost" })} text-scout-danger`}
            disabled={props.removePending}
            onClick={() => {
              props.onRemove(member.discordUserId);
              props.onClose();
            }}
          >
            Remove
          </button>
          <Chip
            variant="ghost"
            ref={focusOnMount}
            onClick={() => {
              setConfirming(false);
            }}
          >
            Keep
          </Chip>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {props.canRevoke ? (
            <button
              type="button"
              className={`${chipVariants({ variant: "ghost" })} mr-auto text-scout-danger`}
              disabled={props.removePending}
              onClick={() => {
                setConfirming(true);
              }}
            >
              Remove access
            </button>
          ) : null}
          <Chip variant="ghost" onClick={props.onClose}>
            Cancel
          </Chip>
          {props.canGrant ? (
            <Chip
              variant="go"
              disabled={props.savePending || permissions.length === 0}
              onClick={() => {
                props.onSave(member.discordUserId, permissions, props.onClose);
              }}
            >
              {props.savePending ? "Saving…" : "Save"}
            </Chip>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** One person with access; "Change" opens their choices in place. */
export function PersonRow(
  props: PersonChanges & { member: AccessMember; you: boolean },
) {
  const { member } = props;
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <SentenceRow
        leading={<PersonInitial name={member.username} you={props.you} />}
        sentence={<b className="[overflow-wrap:anywhere]">{member.username}</b>}
        detail={accessLine(member.role, member.permissions)}
        trailing={
          props.canGrant || props.canRevoke ? (
            <Chip
              variant="ghost"
              aria-expanded={open}
              aria-label={`Change ${member.username}’s access`}
              onClick={() => {
                setOpen(!open);
              }}
            >
              Change
            </Chip>
          ) : undefined
        }
      />
      {open ? (
        <PersonEditor
          {...props}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
