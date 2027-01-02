/**
 * The player query's filters, under the names the old page put in its address
 * and the server reads.
 */
export const DATE_FILTERS = [
  { name: "registeredAfter", label: "First joined on or after" },
  { name: "registeredBefore", label: "First joined on or before" },
  { name: "lastSeenAfter", label: "Last seen on or after" },
  { name: "lastSeenBefore", label: "Last seen on or before" },
] as const;

export const TEXT_FILTERS = [
  { name: "minPlaytimeHours", label: "At least this many hours played" },
  { name: "maxPlaytimeHours", label: "At most this many hours played" },
  { name: "primaryGroup", label: "Rank" },
  { name: "town", label: "Town" },
  { name: "joinAddress", label: "Join address" },
  { name: "countryCode", label: "Country code, 2 letters" },
] as const;

/** The query the server and the address take, from the form's fields. */
export function querySearch(form: FormData): string {
  const params = new URLSearchParams();
  for (const { name } of [...DATE_FILTERS, ...TEXT_FILTERS]) {
    const raw = form.get(name);
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value !== "")
      params.set(name, name === "countryCode" ? value.toUpperCase() : value);
  }
  const groups = form
    .getAll("activityGroups")
    .filter((group) => typeof group === "string");
  if (groups.length > 0) params.set("activityGroups", groups.join(","));
  const platform = form.get("platform");
  if (typeof platform === "string" && platform !== "all")
    params.set("platform", platform);
  // Old links wrote "1", which the server still reads as true.
  const bounced = form.get("hasBounce");
  if (bounced === "true" || bounced === "1") params.set("hasBounce", "true");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/**
 * An address's filters as the form would write them. The server reads one value
 * a name, as typed, so repeated groups are joined and text is trimmed first.
 */
export function addressSearch(search: string): string {
  const form = new FormData();
  for (const [name, value] of new URLSearchParams(search)) {
    const values =
      name === "activityGroups"
        ? value.split(",").map((group) => group.trim())
        : [value];
    for (const each of values.filter((item) => item !== ""))
      form.append(name, each);
  }
  return querySearch(form);
}
