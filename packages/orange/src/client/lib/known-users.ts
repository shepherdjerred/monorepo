import { useSyncExternalStore } from "react";
import knownUsers from "@shepherdjerred/orange/shared/known-users.json";
import {
  getAppearance,
  getDefaultAppearance,
  subscribeAppearance,
} from "./appearance.ts";

type KnownUser = (typeof knownUsers)[number];

const BY_USERNAME = new Map<string, KnownUser>(
  knownUsers.map((user) => [user.username, user]),
);

/** Who a well-known user is, or null if unknown or switched off. */
export function useKnownUser(username: string): KnownUser | null {
  const { showKnownUsers } = useSyncExternalStore(
    subscribeAppearance,
    getAppearance,
    getDefaultAppearance,
  );
  return showKnownUsers ? (BY_USERNAME.get(username) ?? null) : null;
}
