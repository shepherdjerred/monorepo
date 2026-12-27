import {
  ActivityGroupSchema,
  PlatformSchema,
  type ActivityGroup,
  type Platform,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export type StaffQueryFilters = {
  readonly registeredAfter: string;
  readonly registeredBefore: string;
  readonly lastSeenAfter: string;
  readonly lastSeenBefore: string;
  readonly minPlaytimeHours: string;
  readonly maxPlaytimeHours: string;
  readonly activityGroups: readonly ActivityGroup[];
  readonly platform: Platform | "all";
  readonly primaryGroup: string;
  readonly town: string;
  readonly joinAddress: string;
  readonly countryCode: string;
  readonly hasBounce: boolean;
};

export const DEFAULT_STAFF_QUERY_FILTERS: StaffQueryFilters = {
  registeredAfter: "",
  registeredBefore: "",
  lastSeenAfter: "",
  lastSeenBefore: "",
  minPlaytimeHours: "",
  maxPlaytimeHours: "",
  activityGroups: [],
  platform: "all",
  primaryGroup: "",
  town: "",
  joinAddress: "",
  countryCode: "",
  hasBounce: false,
};

function parseActivityGroupsParam(params: URLSearchParams): ActivityGroup[] {
  const seen = new Set<ActivityGroup>();
  for (const raw of params.getAll("activityGroups")) {
    for (const token of raw.split(",")) {
      const parsed = ActivityGroupSchema.safeParse(token.trim());
      if (parsed.success) {
        seen.add(parsed.data);
      }
    }
  }
  return [...seen];
}

export function parseStaffQueryFilters(search: string): StaffQueryFilters {
  const params = new URLSearchParams(search);
  const get = (key: string): string => (params.get(key) ?? "").trim();
  const platformParsed = PlatformSchema.safeParse(params.get("platform"));
  const hasBounceRaw = params.get("hasBounce");
  return {
    registeredAfter: get("registeredAfter"),
    registeredBefore: get("registeredBefore"),
    lastSeenAfter: get("lastSeenAfter"),
    lastSeenBefore: get("lastSeenBefore"),
    minPlaytimeHours: get("minPlaytimeHours"),
    maxPlaytimeHours: get("maxPlaytimeHours"),
    activityGroups: parseActivityGroupsParam(params),
    platform: platformParsed.success ? platformParsed.data : "all",
    primaryGroup: get("primaryGroup"),
    town: get("town"),
    joinAddress: get("joinAddress"),
    countryCode: get("countryCode").toUpperCase(),
    hasBounce: hasBounceRaw === "true" || hasBounceRaw === "1",
  };
}

const STAFF_STRING_FILTER_KEYS = [
  "registeredAfter",
  "registeredBefore",
  "lastSeenAfter",
  "lastSeenBefore",
  "minPlaytimeHours",
  "maxPlaytimeHours",
  "primaryGroup",
  "town",
  "joinAddress",
] as const;

export function buildStaffQuerySearch(filters: StaffQueryFilters): string {
  const params = new URLSearchParams();
  for (const key of STAFF_STRING_FILTER_KEYS) {
    const val = filters[key].trim();
    if (val.length > 0) {
      params.set(key, val);
    }
  }
  const extra: readonly (readonly [boolean, string, string])[] = [
    [
      filters.countryCode.trim().length > 0,
      "countryCode",
      filters.countryCode.trim().toUpperCase(),
    ],
    [
      filters.activityGroups.length > 0,
      "activityGroups",
      filters.activityGroups.join(","),
    ],
    [filters.platform !== "all", "platform", filters.platform],
    [filters.hasBounce, "hasBounce", "true"],
  ];
  for (const [include, key, value] of extra) {
    if (include) {
      params.set(key, value);
    }
  }
  const s = params.toString();
  return s.length === 0 ? "" : `?${s}`;
}
