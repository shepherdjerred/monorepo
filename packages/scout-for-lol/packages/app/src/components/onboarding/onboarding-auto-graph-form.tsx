import {
  DiscordChannelIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { SwitchRow } from "@scout-for-lol/design-system/domain/rows/switch-row";
import { RiotIdCombobox } from "#src/components/riot-id-combobox.tsx";
import {
  findRegion,
  REGIONS,
  regionLabel,
  type RegionValue,
} from "#src/lib/regions.ts";

/**
 * Riot ID, region, channel and the ARAM switch for finding who you play with,
 * beside the way into adding people one at a time.
 */
export function AutoGraphSeedForm(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  channelId: DiscordChannelId;
  region: RegionValue;
  riotId: string;
  regionNotice: string | null;
  excludeAram: boolean;
  formError: string | null;
  isBusy: boolean;
  isTrackingInitial: boolean;
  hasTrackedSeeds: boolean;
  onChannelChange: (channelId: DiscordChannelId) => void;
  onExcludeAramChange: (checked: boolean) => void;
  onRegionChange: (region: RegionValue) => void;
  onRiotIdChange: (riotId: string) => void;
  onRegionNoticeChange: (notice: string | null) => void;
  onAddMyself: () => void;
  onSubmit: () => void;
}) {
  const submitLabel = props.isTrackingInitial
    ? "Tracking…"
    : props.hasTrackedSeeds
      ? "Add and find more"
      : "Find who I play with";

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      className="grid gap-5"
    >
      <Field>
        <Label htmlFor="auto-setup-riot-id">Riot ID</Label>
        <RiotIdCombobox
          id="auto-setup-riot-id"
          name="riotId"
          guildId={props.guildId}
          region={props.region}
          value={props.riotId}
          onValueChange={(nextValue) => {
            props.onRegionNoticeChange(null);
            props.onRiotIdChange(nextValue);
          }}
          onSelectAccount={({
            riotId: pickedRiotId,
            region: accountRegion,
          }) => {
            const matched = findRegion(accountRegion);
            const changed = matched !== null && matched !== props.region;
            props.onRegionNoticeChange(
              changed
                ? `Region set to ${regionLabel(matched)} for ${pickedRiotId}.`
                : null,
            );
            props.onRiotIdChange(pickedRiotId);
            if (matched !== null) props.onRegionChange(matched);
          }}
          placeholder="Name#TAG"
          required={!props.hasTrackedSeeds}
        />
      </Field>
      <Field>
        <Label htmlFor="auto-setup-region">Region</Label>
        <select
          id="auto-setup-region"
          name="region"
          className="scout-control"
          value={props.region}
          disabled={props.isBusy}
          onChange={(event) => {
            const matched = findRegion(event.target.value);
            if (matched !== null) props.onRegionChange(matched);
          }}
        >
          {REGIONS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.name}
            </option>
          ))}
        </select>
      </Field>
      {props.regionNotice !== null && (
        <p className="m-0 text-sm text-scout-subtle" role="status">
          {props.regionNotice}
        </p>
      )}
      <Field>
        <Label htmlFor="auto-setup-channel">Post games in</Label>
        <select
          id="auto-setup-channel"
          name="channelId"
          className="scout-control"
          value={props.channelId}
          disabled={props.isBusy}
          onChange={(event) => {
            const parsed = DiscordChannelIdSchema.safeParse(event.target.value);
            if (parsed.success) props.onChannelChange(parsed.data);
          }}
        >
          {props.channels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              #{channel.name}
            </option>
          ))}
        </select>
      </Field>
      <SwitchRow
        label="Exclude ARAM and ARAM Mayhem"
        checked={props.excludeAram}
        disabled={props.isBusy}
        onCheckedChange={props.onExcludeAramChange}
      />
      {props.formError !== null && <FieldError>{props.formError}</FieldError>}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className={chipVariants({ variant: "ghost" })}
          disabled={props.isBusy}
          onClick={props.onAddMyself}
        >
          Add people myself
        </button>
        <button
          type="submit"
          className={chipVariants({
            variant: props.hasTrackedSeeds ? "default" : "go",
          })}
          disabled={props.isBusy}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
