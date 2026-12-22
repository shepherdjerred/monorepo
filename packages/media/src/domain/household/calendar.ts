export function seriesLifecycleStatus(status: string | undefined) {
  if (status === undefined) return "unknown" as const;
  switch (status) {
    case "Ended":
      return "ended" as const;
    case "Canceled":
      return "cancelled" as const;
    case "Returning Series":
    case "In Production":
    case "Planned":
    case "Pilot":
      return "continuing" as const;
    default:
      return "unknown" as const;
  }
}
