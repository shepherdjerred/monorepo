/** One day of the activity calendar, as the heatmap and its table draw it. */
export type CalendarHeatmapPoint = {
  readonly day: string;
  readonly activeHours: number;
  readonly connectedHours: number;
  readonly sessions: number;
};
