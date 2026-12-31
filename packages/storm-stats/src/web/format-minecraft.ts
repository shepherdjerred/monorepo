const MOON_PHASE_LABELS: readonly string[] = [
  "Full Moon",
  "Waning Gibbous",
  "Last Quarter",
  "Waning Crescent",
  "New Moon",
  "Waxing Crescent",
  "First Quarter",
  "Waxing Gibbous",
];

export function formatMoonPhase(phase: number): string {
  const normalized = ((Math.trunc(phase) % 8) + 8) % 8;
  return MOON_PHASE_LABELS[normalized] ?? "Full Moon";
}

export function formatMinecraftTime(dayTime: number): string {
  const ticks = ((Math.trunc(dayTime) % 24_000) + 24_000) % 24_000;
  const totalMinutes = Math.floor(((ticks + 6000) % 24_000) * (1440 / 24_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const period = hours >= 12 ? "PM" : "AM";
  const displayHour = hours % 12 === 0 ? 12 : hours % 12;
  return `${String(displayHour)}:${String(minutes).padStart(2, "0")} ${period}`;
}
