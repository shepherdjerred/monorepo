import {
  ALL_PERMISSIONS,
  ROLES,
  permissionKey,
  permissionsForRole,
  type Permission,
  type PermissionSet,
} from "@scout-for-lol/data";
import { Checkbox } from "@scout-for-lol/design-system/components/forms/checkbox";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { permissionLabel } from "#src/components/chrome/forbidden-panel.tsx";
import {
  ACCESS_AREAS,
  hasArea,
  mayChange,
  toggleArea,
} from "#src/lib/server/access-areas.ts";

export type AccessChoicesProps = {
  idPrefix: string;
  selected: readonly Permission[];
  onChange: (permissions: Permission[]) => void;
  /** The viewer's own permissions: they can give only these. */
  perms: PermissionSet;
  /** Access that has to stay, for a viewer who may not revoke. */
  locked?: readonly Permission[];
};

/** A neutral tick: gold is kept for "you". */
const TICK =
  "border-[var(--scout-color-text-muted)] data-[state=checked]:border-[var(--scout-color-text)] data-[state=checked]:bg-[var(--scout-color-text)] data-[state=checked]:text-[var(--scout-color-surface)] disabled:cursor-not-allowed disabled:opacity-50";

function PermissionBoxes(props: AccessChoicesProps) {
  const selected = new Set(props.selected.map((one) => permissionKey(one)));
  const locked = new Set((props.locked ?? []).map((one) => permissionKey(one)));
  return (
    <fieldset className="m-0 grid gap-2 border-0 p-0 sm:grid-cols-2">
      <legend className="scout-sr-only">Single permissions</legend>
      {ALL_PERMISSIONS.map((permission) => {
        const key = permissionKey(permission);
        const id = `${props.idPrefix}-${key}`;
        const checked = selected.has(key);
        return (
          <label key={key} htmlFor={id} className="flex items-start gap-2">
            <Checkbox
              id={id}
              name={`${props.idPrefix}-permission`}
              value={key}
              className={TICK}
              checked={checked}
              disabled={
                checked
                  ? locked.has(key)
                  : !props.perms.can(permission.resource, permission.action)
              }
              onCheckedChange={(next) => {
                props.onChange(
                  next === true
                    ? [...props.selected, permission]
                    : props.selected.filter(
                        (one) => permissionKey(one) !== key,
                      ),
                );
              }}
            />
            <span>{permissionLabel(permission)}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * What someone can manage: whole areas at a press, with the ready-made roles
 * and single permissions folded away.
 */
export function AccessChoices(props: AccessChoicesProps) {
  const allowed = (next: readonly Permission[]) =>
    mayChange({
      selected: props.selected,
      next,
      canAdd: (one) => props.perms.can(one.resource, one.action),
      locked: props.locked ?? [],
    });
  return (
    <div className="grid min-w-0 gap-3">
      <div
        role="group"
        aria-label="They can manage"
        className="flex flex-wrap gap-2"
      >
        {ACCESS_AREAS.map((area) => {
          const pressed = hasArea(props.selected, area.id);
          const next = toggleArea(props.selected, area.id);
          return (
            <Chip
              key={area.id}
              pressed={pressed}
              disabled={!allowed(next)}
              onClick={() => {
                props.onChange(next);
              }}
            >
              {area.label}
            </Chip>
          );
        })}
      </div>
      <Fold summary="More choices">
        <div className="grid gap-3">
          <div role="group" aria-label="Roles" className="flex flex-wrap gap-2">
            {ROLES.filter((role) => role.id !== "admin").map((role) => {
              const next = permissionsForRole(role.id);
              const chosen = new Set(
                props.selected.map((one) => permissionKey(one)),
              );
              return (
                <Chip
                  key={role.id}
                  pressed={
                    next.length === chosen.size &&
                    next.every((one) => chosen.has(permissionKey(one)))
                  }
                  disabled={!allowed(next)}
                  onClick={() => {
                    props.onChange(next);
                  }}
                >
                  {role.label}
                </Chip>
              );
            })}
          </div>
          <PermissionBoxes {...props} />
        </div>
      </Fold>
    </div>
  );
}
