import {
  collectWeatherGreetings,
  type WelcomeAmbient,
  type WelcomeGreetingEntry,
  type WelcomeGreetingIcon,
} from "#src/features/chat/welcome/welcome-weather-greetings.ts";

const WEATHER_ICONS = new Set<WelcomeGreetingIcon>([
  "cloud",
  "partly_cloudy",
  "rain",
  "drizzle",
  "snow",
  "storm",
  "fog",
  "wind",
]);

export function isWeatherGreetingIcon(icon: WelcomeGreetingIcon): boolean {
  return WEATHER_ICONS.has(icon);
}

type TimeSlot =
  | "late_night"
  | "early_morning"
  | "morning"
  | "midday"
  | "afternoon"
  | "evening"
  | "night";

function resolveTimeSlot(hour: number): TimeSlot {
  if (hour < 5) return "late_night";
  if (hour < 8) return "early_morning";
  if (hour < 12) return "morning";
  if (hour < 14) return "midday";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "night";
}

function slotPeriodWord(slot: TimeSlot): string {
  switch (slot) {
    case "late_night":
    case "night":
      return "night";
    case "early_morning":
    case "morning":
      return "morning";
    case "midday":
    case "afternoon":
      return "afternoon";
    case "evening":
      return "evening";
  }
}

function isThanksgiving(date: Date): boolean {
  if (date.getMonth() !== 10 || date.getDay() !== 4) return false;
  const day = date.getDate();
  return day >= 22 && day <= 28;
}

function entry(text: string, icon: WelcomeGreetingIcon): WelcomeGreetingEntry {
  return { text, icon };
}

function collectCalendarGreetings(
  date: Date,
  name: string,
): readonly WelcomeGreetingEntry[] {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const year = String(date.getFullYear());
  if (month === 12 && day === 31) {
    return [
      entry(`Last day of ${year}, ${name}`, "sparkle"),
      entry(`Wrapping up ${year}, ${name}`, "sparkle"),
      entry(`One last afternoon in ${year}, ${name}`, "sparkle"),
    ];
  }
  if (month === 1 && day === 1) {
    return [
      entry(`Happy New Year, ${name}`, "sparkle"),
      entry(`Fresh slate for ${year}, ${name}`, "sparkle"),
    ];
  }
  if (month === 10 && day === 31) {
    return [
      entry(`Happy Halloween, ${name}`, "moon"),
      entry(`Spooky season, ${name}`, "moon"),
    ];
  }
  if (month === 12 && day === 25) {
    return [
      entry(`Merry Christmas, ${name}`, "sparkle"),
      entry(`Quiet holiday, ${name}`, "snow"),
    ];
  }
  if (isThanksgiving(date)) {
    return [entry(`Happy Thanksgiving, ${name}`, "sparkle")];
  }
  return [];
}

function collectDayOfWeekGreetings(
  date: Date,
  slot: TimeSlot,
  name: string,
): readonly WelcomeGreetingEntry[] {
  const dow = date.getDay();
  const period = slotPeriodWord(slot);
  if (dow === 1 && (slot === "early_morning" || slot === "morning")) {
    return [
      entry(`Fresh week, ${name}`, "sunrise"),
      entry(`Monday morning — let’s ease in, ${name}`, "coffee"),
    ];
  }
  if (
    dow === 5 &&
    (slot === "afternoon" || slot === "evening" || slot === "night")
  ) {
    return [
      entry(`Almost the weekend, ${name}`, "sparkle"),
      entry(`Happy Friday, ${name}`, "sparkle"),
    ];
  }
  if (dow === 0 || dow === 6) {
    const dayName = dow === 6 ? "Saturday" : "Sunday";
    return [
      entry(`Easy ${dayName}, ${name}`, "coffee"),
      entry(`Slow ${dayName} ${period}, ${name}`, "coffee"),
      entry(`Weekend mode, ${name}`, "coffee"),
    ];
  }
  return [];
}

function collectTimeGreetings(
  slot: TimeSlot,
  name: string,
  city: string | null,
): readonly WelcomeGreetingEntry[] {
  const inCity = city === null ? "" : ` in ${city}`;
  switch (slot) {
    case "late_night":
      return [
        entry(`Still up, ${name}?`, "moon"),
        entry(`Quiet hours${inCity}, ${name}`, "moon"),
        entry(`Late-night thoughts, ${name}?`, "moon"),
        entry(`Burning the midnight oil, ${name}?`, "moon"),
      ];
    case "early_morning":
      return [
        entry(`Early start, ${name}`, "sunrise"),
        entry(`Quiet morning${inCity}, ${name}`, "sunrise"),
        entry(
          city === null
            ? `Up with the sun, ${name}`
            : `Up before ${city}, ${name}`,
          "sunrise",
        ),
      ];
    case "morning":
      return [
        entry(`Good morning, ${name}`, "sun"),
        entry(`Morning, ${name} — what’s on the docket?`, "coffee"),
        entry(`Fresh morning${inCity}, ${name}`, "sun"),
      ];
    case "midday":
      return [
        entry(`Good afternoon, ${name}`, "sun"),
        entry(`Midday check-in, ${name}`, "coffee"),
        entry(`Halfway through the day, ${name}`, "sun"),
      ];
    case "afternoon":
      return [
        entry(`Good afternoon, ${name}`, "sun"),
        entry(`Afternoon, ${name} — what are we tackling?`, "sun"),
        entry(`Steady afternoon${inCity}, ${name}`, "sun"),
      ];
    case "evening":
      return [
        entry(`Good evening, ${name}`, "sunset"),
        entry(`Evening${inCity}, ${name}`, "sunset"),
        entry(`Winding down or diving in, ${name}?`, "sunset"),
      ];
    case "night":
      return [
        entry(`Good evening, ${name}`, "moon"),
        entry(`Quiet night${inCity}, ${name}`, "moon"),
        entry(`One more thing before bed, ${name}?`, "moon"),
      ];
  }
}

export function buildWelcomeEntries(opts: {
  readonly clockMs: number;
  readonly ambient?: WelcomeAmbient | null | undefined;
  readonly name?: string;
}): readonly WelcomeGreetingEntry[] {
  const date = new Date(opts.clockMs);
  const name = opts.name ?? "Jerred";
  const slot = resolveTimeSlot(date.getHours());
  const city = opts.ambient?.city ?? null;

  const calendar = collectCalendarGreetings(date, name);
  const weather =
    opts.ambient === undefined || opts.ambient === null
      ? []
      : collectWeatherGreetings(opts.ambient, slotPeriodWord(slot), name);
  const dow = collectDayOfWeekGreetings(date, slot, name);
  const time = collectTimeGreetings(slot, name, city);

  const seen = new Set<string>();
  const unique: WelcomeGreetingEntry[] = [];
  for (const item of [...calendar, ...weather, ...dow, ...time]) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    unique.push(item);
  }
  return unique;
}

export function buildWelcomeCandidates(opts: {
  readonly clockMs: number;
  readonly ambient?: WelcomeAmbient | null | undefined;
  readonly name?: string;
}): readonly string[] {
  return buildWelcomeEntries(opts).map((item) => item.text);
}

export function pickWelcomeGreetingEntry(opts: {
  readonly kind: "home" | "topic";
  readonly clockMs: number;
  readonly ambient?: WelcomeAmbient | null | undefined;
  readonly seed?: number;
  readonly name?: string;
}): WelcomeGreetingEntry {
  if (opts.kind === "home") return entry("Home", "sparkle");
  const candidates = buildWelcomeEntries(opts);
  if (candidates.length === 0) {
    return entry(`Hello, ${opts.name ?? "Jerred"}`, "sun");
  }
  const idx = Math.abs(Math.floor(opts.seed ?? 0)) % candidates.length;
  return candidates[idx] ?? candidates[0] ?? entry("Hello", "sun");
}

export function pickWelcomeGreeting(opts: {
  readonly kind: "home" | "topic";
  readonly clockMs: number;
  readonly ambient?: WelcomeAmbient | null | undefined;
  readonly seed?: number;
  readonly name?: string;
}): string {
  return pickWelcomeGreetingEntry(opts).text;
}

export function formatAmbientDateLabel(clockMs: number): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(clockMs));
}
