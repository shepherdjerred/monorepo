import type { PickerOption } from "@shepherdjerred/console-ui";

export type ExplorePanelProps = {
  readonly days: number;
  readonly siteKey: string | undefined;
  readonly eventOptions: readonly PickerOption[];
  readonly siteOptions: readonly PickerOption[];
  readonly onSiteChange: (siteKey: string | undefined) => void;
};
