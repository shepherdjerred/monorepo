import type { Context } from "hono";
import {
  ActivityGroupSchema,
  PlatformSchema,
  PlayerSortFieldSchema,
  type ActivityGroup,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { PlayersQueryOptions } from "./queries/players.ts";
import type { StaffQueryFilters } from "./queries/staff-filters.ts";

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isInteger(n) ? n : undefined;
}

function parseOptionalFloat(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1") {
    return true;
  }
  return lower === "false" || lower === "0" ? false : undefined;
}

function parseOrderParam(raw: string | undefined): "asc" | "desc" | undefined {
  return raw === "asc" || raw === "desc" ? raw : undefined;
}

export function parsePlayersQuery(c: Context): PlayersQueryOptions {
  const search = c.req.query("search") ?? c.req.query("q");
  const sortRaw = c.req.query("sort") ?? c.req.query("sortBy");
  const sortParsed = PlayerSortFieldSchema.safeParse(sortRaw);
  const order = parseOrderParam(
    c.req.query("order") ?? c.req.query("sortDir") ?? c.req.query("dir"),
  );
  const groupRaw = c.req.query("activityGroup") ?? c.req.query("group");
  const groupParsed = ActivityGroupSchema.safeParse(groupRaw);
  const platformParsed = PlatformSchema.safeParse(c.req.query("platform"));
  const onlineOnly = parseOptionalBool(c.req.query("online"));
  const town = c.req.query("town");
  const page = parseOptionalInt(c.req.query("page"));
  const pageSize = parseOptionalInt(
    c.req.query("pageSize") ?? c.req.query("limit"),
  );

  return {
    ...(search === undefined ? {} : { search }),
    ...(sortParsed.success ? { sort: sortParsed.data } : {}),
    ...(order === undefined ? {} : { order }),
    ...(groupParsed.success ? { activityGroup: groupParsed.data } : {}),
    ...(platformParsed.success ? { platform: platformParsed.data } : {}),
    ...(onlineOnly === undefined ? {} : { onlineOnly }),
    ...(town === undefined ? {} : { town }),
    ...(page === undefined ? {} : { page }),
    ...(pageSize === undefined ? {} : { pageSize }),
  };
}

function parseActivityGroupList(
  raw: string | undefined,
): ActivityGroup[] | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const groups: ActivityGroup[] = [];
  for (const token of raw.split(",")) {
    const parsed = ActivityGroupSchema.safeParse(token.trim());
    if (parsed.success) {
      groups.push(parsed.data);
    }
  }
  return groups.length > 0 ? groups : undefined;
}

export function parseStaffIdentityFilters(c: Context): StaffQueryFilters {
  const search = c.req.query("search") ?? c.req.query("q");
  const activityGroups = parseActivityGroupList(
    c.req.query("activityGroups") ??
      c.req.query("activityGroup") ??
      c.req.query("group"),
  );
  const platformParsed = PlatformSchema.safeParse(c.req.query("platform"));
  const primaryGroup = c.req.query("primaryGroup");
  const countryCode = c.req.query("countryCode") ?? c.req.query("country");
  const joinAddress = c.req.query("joinAddress");
  const town = c.req.query("town");
  const registeredAfter = c.req.query("registeredAfter");
  const registeredBefore = c.req.query("registeredBefore");
  const lastSeenAfter = c.req.query("lastSeenAfter");
  const lastSeenBefore = c.req.query("lastSeenBefore");

  return {
    ...(search === undefined ? {} : { search }),
    ...(activityGroups === undefined ? {} : { activityGroups }),
    ...(platformParsed.success ? { platform: platformParsed.data } : {}),
    ...(primaryGroup === undefined ? {} : { primaryGroup }),
    ...(countryCode === undefined ? {} : { countryCode }),
    ...(joinAddress === undefined ? {} : { joinAddress }),
    ...(town === undefined ? {} : { town }),
    ...(registeredAfter === undefined ? {} : { registeredAfter }),
    ...(registeredBefore === undefined ? {} : { registeredBefore }),
    ...(lastSeenAfter === undefined ? {} : { lastSeenAfter }),
    ...(lastSeenBefore === undefined ? {} : { lastSeenBefore }),
  };
}

export function parseStaffNumericFilters(c: Context): StaffQueryFilters {
  const minActiveHours = parseOptionalFloat(
    c.req.query("minActiveHours") ?? c.req.query("minPlaytimeHours"),
  );
  const maxActiveHours = parseOptionalFloat(
    c.req.query("maxActiveHours") ?? c.req.query("maxPlaytimeHours"),
  );
  const minSessions = parseOptionalInt(c.req.query("minSessions"));
  const minActivityIndex = parseOptionalFloat(c.req.query("minActivityIndex"));
  const seenWithinDays = parseOptionalFloat(
    c.req.query("seenWithinDays") ?? c.req.query("lastSeenDays"),
  );
  const registeredWithinDays = parseOptionalFloat(
    c.req.query("registeredWithinDays") ?? c.req.query("firstSeenDays"),
  );
  const hasBounces = parseOptionalBool(
    c.req.query("hasBounces") ?? c.req.query("hasBounce"),
  );
  const online = parseOptionalBool(c.req.query("online"));
  const sortParsed = PlayerSortFieldSchema.safeParse(
    c.req.query("sort") ?? c.req.query("sortBy"),
  );
  const order = parseOrderParam(c.req.query("order") ?? c.req.query("dir"));
  const limit = parseOptionalInt(c.req.query("limit"));

  return {
    ...(minActiveHours === undefined ? {} : { minActiveHours }),
    ...(maxActiveHours === undefined ? {} : { maxActiveHours }),
    ...(minSessions === undefined ? {} : { minSessions }),
    ...(minActivityIndex === undefined ? {} : { minActivityIndex }),
    ...(seenWithinDays === undefined ? {} : { seenWithinDays }),
    ...(registeredWithinDays === undefined ? {} : { registeredWithinDays }),
    ...(hasBounces === undefined ? {} : { hasBounces }),
    ...(online === undefined ? {} : { online }),
    ...(sortParsed.success ? { sort: sortParsed.data } : {}),
    ...(order === undefined ? {} : { order }),
    ...(limit === undefined ? {} : { limit }),
  };
}
