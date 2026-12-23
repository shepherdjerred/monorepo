import { useId } from "react";
import type { CreationIntentKind, DiscordChannelId } from "@scout-for-lol/data";
import {
  scheduleOptionsFor,
  type EditableIntentDefaults,
} from "#src/lib/explore/explore-intent-cards.ts";

export type EditableChannelOption = {
  readonly id: DiscordChannelId;
  readonly name: string;
};

function editableControlsVisibility(
  kind: CreationIntentKind,
  values: EditableIntentDefaults,
  channels: readonly EditableChannelOption[],
) {
  const isReport = kind === "report" || kind === "report_update";
  const showTitle =
    values.title !== undefined && (isReport || kind === "competition");
  const showChannel = values.channelId !== undefined && channels.length > 0;
  const showSchedule =
    isReport &&
    (values.cronExpression !== undefined ||
      values.scheduleTimezone !== undefined);
  const showIncludeAll =
    kind === "competition" && values.includeAllTrackedPlayers !== undefined;
  return {
    showTitle,
    showChannel,
    showSchedule,
    showIncludeAll,
    anyVisible: showTitle || showChannel || showSchedule || showIncludeAll,
  };
}

function ScheduleOverrideFields(props: {
  readonly idPrefix: string;
  readonly cronExpression?: string | undefined;
  readonly scheduleTimezone?: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<EditableIntentDefaults>) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {props.cronExpression !== undefined && (
        <label
          className="flex flex-col gap-1"
          htmlFor={`${props.idPrefix}-schedule`}
        >
          <span className="font-medium text-scout-subtle">Schedule</span>
          <select
            id={`${props.idPrefix}-schedule`}
            name="cronExpression"
            disabled={props.disabled}
            value={props.cronExpression}
            onChange={(event) => {
              props.onChange({ cronExpression: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          >
            {scheduleOptionsFor(props.cronExpression).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {props.scheduleTimezone !== undefined && (
        <label className="flex flex-col gap-1" htmlFor={`${props.idPrefix}-tz`}>
          <span className="font-medium text-scout-subtle">Timezone</span>
          <input
            id={`${props.idPrefix}-tz`}
            name="scheduleTimezone"
            type="text"
            disabled={props.disabled}
            value={props.scheduleTimezone}
            onChange={(event) => {
              props.onChange({ scheduleTimezone: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          />
        </label>
      )}
    </div>
  );
}

export function EditableIntentControls(props: {
  readonly kind: CreationIntentKind;
  readonly values: EditableIntentDefaults;
  readonly channels: readonly EditableChannelOption[];
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<EditableIntentDefaults>) => void;
}) {
  const idPrefix = useId();
  const { kind, values, channels, disabled, onChange } = props;
  const visibility = editableControlsVisibility(kind, values, channels);
  if (!visibility.anyVisible) return null;

  return (
    <div
      className="grid gap-2 rounded-md border border-scout-border/70 bg-scout-canvas/60 p-2.5 text-xs"
      aria-label="Adjust before confirming"
    >
      {visibility.showTitle && (
        <label className="flex flex-col gap-1" htmlFor={`${idPrefix}-title`}>
          <span className="font-medium text-scout-subtle">Title</span>
          <input
            id={`${idPrefix}-title`}
            name="title"
            type="text"
            maxLength={100}
            disabled={disabled}
            value={values.title}
            onChange={(event) => {
              onChange({ title: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          />
        </label>
      )}

      {visibility.showChannel && (
        <label className="flex flex-col gap-1" htmlFor={`${idPrefix}-channel`}>
          <span className="font-medium text-scout-subtle">Channel</span>
          <select
            id={`${idPrefix}-channel`}
            name="channelId"
            disabled={disabled}
            value={values.channelId}
            onChange={(event) => {
              const selected = channels.find(
                (channel) => channel.id === event.target.value,
              );
              if (selected !== undefined) {
                onChange({ channelId: selected.id });
              }
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          >
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {visibility.showSchedule && (
        <ScheduleOverrideFields
          idPrefix={idPrefix}
          cronExpression={values.cronExpression}
          scheduleTimezone={values.scheduleTimezone}
          disabled={disabled}
          onChange={onChange}
        />
      )}

      {visibility.showIncludeAll && (
        <label
          className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-scout-ink"
          htmlFor={`${idPrefix}-include-all`}
        >
          <input
            id={`${idPrefix}-include-all`}
            name="includeAllTrackedPlayers"
            type="checkbox"
            disabled={disabled}
            checked={values.includeAllTrackedPlayers}
            onChange={(event) => {
              onChange({ includeAllTrackedPlayers: event.target.checked });
            }}
            className="size-3.5 rounded border-scout-border"
          />
          <span>Include all tracked players in this server</span>
        </label>
      )}
    </div>
  );
}
