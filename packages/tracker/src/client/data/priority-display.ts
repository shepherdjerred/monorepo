const rankedPriorities = ["Urgent", "High", "Medium", "Low"];

export function priorityCode(value: number): string {
  return rankedPriorities[value - 1] === undefined
    ? "—"
    : `P${String(value - 1)}`;
}

export const priorities = [
  "No priority",
  ...rankedPriorities.map(
    (name, index) => `${priorityCode(index + 1)} · ${name}`,
  ),
];
