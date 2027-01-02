import { useMemo, useState } from "react";
import { zoneName } from "#src/lib/competitions/when.ts";
import { Combobox } from "@scout-for-lol/design-system/components/forms/combobox";

type Zone = {
  id: string;
  label: string;
  offsetMinutes: number;
};

// Formats a zone's UTC offset as "GMT-07:00" (computed once at module load;
// the offset drifts across DST boundaries, which is acceptable for a picker).
function offsetLabel(id: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: id,
    timeZoneName: "longOffset",
  }).formatToParts(new Date());
  return parts.find((part) => part.type === "timeZoneName")?.value ?? "GMT";
}

function offsetToMinutes(label: string): number {
  const match = /GMT(?<sign>[+-])(?<hours>\d{2}):(?<minutes>\d{2})/u.exec(
    label,
  );
  if (match?.groups === undefined) {
    return 0;
  }
  const sign = match.groups["sign"] === "-" ? -1 : 1;
  const hours = Number(match.groups["hours"]);
  const minutes = Number(match.groups["minutes"]);
  return sign * (hours * 60 + minutes);
}

function makeZone(id: string): Zone {
  const offset = offsetLabel(id);
  return {
    id,
    label: `${id} (${offset})`,
    offsetMinutes: offsetToMinutes(offset),
  };
}

const LOCAL_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

// Keep the user's zone, UTC, and common North American/European/Asia-Pacific
// zones present even if the platform's IANA catalog omits one of them.
const PINNED_IDS = [
  ...new Set([
    LOCAL_ZONE,
    "UTC",
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Tokyo",
    "Australia/Sydney",
  ]),
];

const PINNED_ZONES: Zone[] = PINNED_IDS.map((id) => makeZone(id));

const ALL_ZONES: Zone[] = Intl.supportedValuesOf("timeZone")
  .map((id) => makeZone(id))
  .sort((a, b) =>
    a.offsetMinutes === b.offsetMinutes
      ? a.id.localeCompare(b.id)
      : a.offsetMinutes - b.offsetMinutes,
  );

// `Intl.supportedValuesOf("timeZone")` omits some ids the app pins — notably
// "UTC", which `Intl.DateTimeFormat` still accepts. Fold the pinned zones in so
// they are both searchable and committable by exact match, not just visible in
// the resting shortlist.
const ALL_ZONE_IDS = new Set(ALL_ZONES.map((zone) => zone.id));
const SEARCHABLE_ZONES: Zone[] = [
  ...PINNED_ZONES.filter((zone) => !ALL_ZONE_IDS.has(zone.id)),
  ...ALL_ZONES,
];

export function labelForValue(value: string): string {
  return makeZone(value).label;
}

// Show the complete IANA catalog from the first focus, while keeping the user's
// zone and UTC near the top through the catalog's offset ordering. The shared
// combobox caps the visible list and scrolls it, so comprehensive coverage does
// not turn the form into a page-length menu.
//
// At rest the input holds the selected zone's rendered label (`America/New_York
// (GMT-04:00)`), which is not a substring of any zone id — filtering on it
// leaves no items, and the combobox hides its popover when the list is empty.
// So the resting text means "no query", and typed text matches against the
// label so an offset fragment finds zones too.
export function zonesForQuery(
  query: string,
  selectedLabel: string,
  searchPlainNames = false,
): Zone[] {
  const trimmed = query.trim();
  if (trimmed.length === 0 || trimmed === selectedLabel.trim()) {
    return SEARCHABLE_ZONES;
  }
  const needle = trimmed.toLowerCase();
  return SEARCHABLE_ZONES.filter(
    (zone) =>
      zone.label.toLowerCase().includes(needle) ||
      (searchPlainNames && zoneName(zone.id).toLowerCase().includes(needle)),
  );
}

// `Intl.supportedValuesOf("timeZone")` omits aliases (e.g. `US/Pacific`,
// `Etc/UTC`) and SEARCHABLE_ZONES matching is case-sensitive, but
// `Intl.DateTimeFormat` accepts and canonicalizes any valid IANA id/alias. This
// returns the canonical id for a complete, valid zone string, or undefined for
// partial/invalid input (which throws a RangeError).
function canonicalizeTimezone(value: string): string | undefined {
  if (value.length === 0) {
    return undefined;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

// Module scope so the identity is stable: Combobox derives its item signature
// from `items` and `getKey`, and the resting list here is the whole catalog.
function zoneKey(zone: Zone): string {
  return zone.id;
}

export function TimezoneSelect(props: {
  value: string;
  onChange: (tz: string) => void;
  id?: string;
  name?: string;
  required?: boolean;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  onBlur?: () => void;
  /** Shows the chosen zone by its everyday name, "Pacific time". */
  plain?: boolean;
}) {
  const plain = props.plain === true;
  const selectedLabel = plain
    ? zoneName(props.value)
    : labelForValue(props.value);
  // Keyed on selectedLabel so external changes to props.value (initial default,
  // editing an existing report) resync the displayed text without an effect.
  const [queryState, setQueryState] = useState({
    selectedLabel,
    query: selectedLabel,
  });
  const query =
    queryState.selectedLabel === selectedLabel
      ? queryState.query
      : selectedLabel;
  const setQuery = (next: string) => {
    setQueryState({ selectedLabel, query: next });
  };

  const items = useMemo(
    () => zonesForQuery(query, selectedLabel, plain),
    [query, selectedLabel, plain],
  );

  return (
    <Combobox<Zone>
      id={props.id}
      name={props.name}
      required={props.required}
      ariaInvalid={props.ariaInvalid}
      ariaDescribedBy={props.ariaDescribedBy}
      value={query}
      onValueChange={(text) => {
        setQuery(text);
        // Commit as soon as the typed/pasted text is itself a complete, valid
        // zone — without this, typing a valid IANA name and submitting without
        // clicking a result silently keeps the old timezone. Match the pinned/
        // supported list first (id or full label), then fall back to
        // canonicalizing via Intl so aliases and differently-cased ids (e.g.
        // `US/Pacific`, `america/los_angeles`) also commit. Partial text
        // resolves to nothing, so this never fires mid-type.
        const trimmedText = text.trim();
        const canonical =
          SEARCHABLE_ZONES.find(
            (zone) => zone.id === trimmedText || zone.label === trimmedText,
          )?.id ?? canonicalizeTimezone(trimmedText);
        if (canonical !== undefined && canonical !== props.value) {
          props.onChange(canonical);
        }
      }}
      onBlur={() => {
        // Reconcile the field with what's actually committed once editing ends:
        // a valid typed zone was already committed above (so this shows its
        // canonical label); invalid/incomplete text reverts to the current
        // selection instead of silently displaying a value the payload never
        // saved.
        setQuery(selectedLabel);
        props.onBlur?.();
      }}
      items={items}
      isLoading={false}
      openOnEmptyQuery
      placeholder="Search timezones…"
      getKey={zoneKey}
      renderItem={(zone) => zone.label}
      onSelect={(zone) => {
        props.onChange(zone.id);
        const label = plain ? zoneName(zone.id) : zone.label;
        setQueryState({ selectedLabel: label, query: label });
      }}
    />
  );
}
