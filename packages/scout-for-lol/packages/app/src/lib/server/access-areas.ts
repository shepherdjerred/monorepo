import {
  ALL_PERMISSIONS,
  P,
  ROLES,
  permissionKey,
  type DerivedRole,
  type Permission,
  type Resource,
} from "@scout-for-lol/data";
import { match } from "ts-pattern";
import { accessSummary } from "#src/lib/server/manage.ts";

/** "Manager", "Can manage reports": what a member's access comes to. */
export function accessLine(
  role: DerivedRole,
  permissions: readonly Permission[],
): string {
  return match(role)
    .with("admin", () => "Can manage everything")
    .with("custom", () => accessSummary(permissions))
    .with("player", () => "Player")
    .otherwise((id) => ROLES.find((entry) => entry.id === id)?.label ?? id);
}

export type AccessArea =
  | "players"
  | "reports"
  | "competitions"
  | "access"
  | "everything";

export const ACCESS_AREAS: readonly { id: AccessArea; label: string }[] = [
  { id: "players", label: "Players" },
  { id: "reports", label: "Reports" },
  { id: "competitions", label: "Competitions" },
  { id: "access", label: "Access" },
  { id: "everything", label: "Everything" },
];

/** Posting anywhere needs the channel list. */
const CHANNEL_LIST = P("channels", "read");

function of(...resources: Resource[]): Permission[] {
  return ALL_PERMISSIONS.filter((permission) =>
    resources.includes(permission.resource),
  );
}

export function areaPermissions(area: AccessArea): readonly Permission[] {
  return match(area)
    .with("players", () => [
      ...of("subscriptions", "players", "accounts"),
      CHANNEL_LIST,
    ])
    .with("reports", () => [...of("reports"), CHANNEL_LIST])
    .with("competitions", () => [...of("competitions"), CHANNEL_LIST])
    .with("access", () => of("roles"))
    .with("everything", () => [...ALL_PERMISSIONS])
    .exhaustive();
}

function keysOf(permissions: readonly Permission[]): Set<string> {
  return new Set(permissions.map((permission) => permissionKey(permission)));
}

export function hasArea(
  selected: readonly Permission[],
  area: AccessArea,
): boolean {
  const held = keysOf(selected);
  return areaPermissions(area).every((permission) =>
    held.has(permissionKey(permission)),
  );
}

/**
 * The selection after pressing an area: its permissions are added, or taken
 * away except for what another chosen area still needs.
 */
export function toggleArea(
  selected: readonly Permission[],
  area: AccessArea,
): Permission[] {
  const bundle = areaPermissions(area);
  if (!hasArea(selected, area)) {
    const held = keysOf(selected);
    return [
      ...selected,
      ...bundle.filter((permission) => !held.has(permissionKey(permission))),
    ];
  }
  if (area === "everything") return [];
  const stillNeeded = keysOf(
    ACCESS_AREAS.filter(
      (other) =>
        other.id !== area &&
        other.id !== "everything" &&
        hasArea(selected, other.id),
    ).flatMap((other) => areaPermissions(other.id)),
  );
  const dropped = keysOf(bundle);
  return selected.filter((permission) => {
    const key = permissionKey(permission);
    return !dropped.has(key) || stillNeeded.has(key);
  });
}

/**
 * Whether the viewer may go from `selected` to `next`: everything added must be
 * theirs to give, and a member's current access stays unless they may revoke.
 */
export function mayChange(input: {
  selected: readonly Permission[];
  next: readonly Permission[];
  canAdd: (permission: Permission) => boolean;
  /** What must stay: the member's access, for a viewer who can't revoke. */
  locked: readonly Permission[];
}): boolean {
  const before = keysOf(input.selected);
  const after = keysOf(input.next);
  return (
    input.next.every(
      (permission) =>
        before.has(permissionKey(permission)) || input.canAdd(permission),
    ) &&
    input.locked.every((permission) => after.has(permissionKey(permission)))
  );
}
