import {
  DiscordChannelIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FormSection,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { Switch } from "@scout-for-lol/design-system/components/forms/switch";
import { RiotIdCombobox } from "#src/components/riot-id-combobox.tsx";
import {
  findRegion,
  REGIONS,
  regionLabel,
  type RegionValue,
} from "#src/lib/regions.ts";

/**
 * Channel, Exclude ARAM toggle, and Riot ID seed input form for Automatic Setup.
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
  onSubmit: () => void;
}) {
  const submitLabel = props.isTrackingInitial
    ? "Tracking…"
    : props.hasTrackedSeeds
      ? "Track & scan this account"
      : "Track & scan last 50 games";

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      className="space-y-4"
    >
      <FormSection
        legend="Channel & queue filter"
        description="Choose where match reports post for everyone added here."
      >
        <Field>
          <Label htmlFor="auto-setup-channel">Channel</Label>
          <select
            id="auto-setup-channel"
            name="channelId"
            className="scout-control"
            value={props.channelId}
            disabled={props.isBusy}
            onChange={(event) => {
              const parsed = DiscordChannelIdSchema.safeParse(
                event.target.value,
              );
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

        <div className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2.5">
          <div className="space-y-0.5">
            <Label htmlFor="auto-setup-exclude-aram">
              Exclude ARAM / ARAM Mayhem
            </Label>
            <FieldDescription>
              Skip ARAM and ARAM Mayhem notifications for newly tracked players.
            </FieldDescription>
          </div>
          <Switch
            id="auto-setup-exclude-aram"
            checked={props.excludeAram}
            disabled={props.isBusy}
            onCheckedChange={props.onExcludeAramChange}
          />
        </div>
      </FormSection>

      <FormSection
        legend={
          props.hasTrackedSeeds
            ? "Add another seed account"
            : "Your League account"
        }
        description={
          props.hasTrackedSeeds
            ? "Already scanning — enter another Riot ID anytime to branch out further."
            : "Start with your own Riot ID to scan your last 50 matches."
        }
      >
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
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
                  {item.label} — {item.name}
                </option>
              ))}
            </select>
          </Field>

          <Field>
            <Label htmlFor="auto-setup-riot-id">
              Riot ID <span className="text-scout-subtle">(Name#TAG)</span>
            </Label>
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
              placeholder="Search a name or type Name#TAG"
              required
            />
          </Field>
        </div>
        {props.regionNotice !== null && (
          <p className="text-xs text-scout-subtle" role="status">
            {props.regionNotice}
          </p>
        )}
        {props.formError !== null && <FieldError>{props.formError}</FieldError>}
        <div>
          <Button type="submit" disabled={props.isBusy}>
            {submitLabel}
          </Button>
        </div>
      </FormSection>
    </form>
  );
}
