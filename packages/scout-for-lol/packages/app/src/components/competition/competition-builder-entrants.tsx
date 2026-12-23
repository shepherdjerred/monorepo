import { type DiscordGuildId, PlayerIdSchema } from "@scout-for-lol/data";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Input,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { useState } from "react";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function CompetitionBuilderEntrants(props: {
  guildId: DiscordGuildId;
  visibility: "OPEN" | "INVITE_ONLY" | "SERVER_WIDE";
  selected: number[];
  cap: number;
  canInvite: boolean;
  name: string;
  onBlur: () => void;
  onChange: (selected: number[]) => void;
  onIncludeAllChange?: (includeAll: boolean) => void;
}) {
  const trpc = useTRPC();
  const [query, setQuery] = useState("");
  const includeAll = props.visibility === "SERVER_WIDE";
  const players = useQuery(
    trpc.player.listPlayers.queryOptions(
      {
        guildId: props.guildId,
        query: query.trim(),
        limit: 100,
      },
      { enabled: props.canInvite && !includeAll },
    ),
  );

  if (!props.canInvite) {
    return (
      <p className="text-sm text-scout-subtle">
        You need the competition invite permission to choose initial entrants.
        You can still create the competition with an empty roster.
      </p>
    );
  }

  const includeAllToggle =
    props.onIncludeAllChange === undefined ? null : (
      <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
        <div className="space-y-0.5">
          <label
            htmlFor="competition-include-all-entrants"
            className="block cursor-pointer text-sm font-medium text-scout-ink"
          >
            Include all tracked players
          </label>
          <p className="text-xs text-scout-subtle">
            Automatically enrolls every eligible tracked player (up to{" "}
            {props.cap.toString()}) so the competition never starts empty.
          </p>
        </div>
        <input
          id="competition-include-all-entrants"
          name="includeAllEntrants"
          type="checkbox"
          className="size-6 shrink-0"
          checked={includeAll}
          onChange={(event) => {
            props.onIncludeAllChange?.(event.currentTarget.checked);
          }}
        />
      </div>
    );

  if (includeAll) {
    return (
      <div className="space-y-3">
        {includeAllToggle}
        <p className="text-sm text-scout-subtle">
          Scout will enroll every eligible tracked player, oldest tracked first,
          up to the {props.cap.toString()}-player cap.
        </p>
      </div>
    );
  }

  const selectedIds = new Set(props.selected);
  const loadedPlayerIds = (players.data?.items ?? []).map((player) =>
    PlayerIdSchema.parse(player.id),
  );

  return (
    <div className="space-y-3">
      {includeAllToggle}
      <div className="space-y-2">
        <Label htmlFor="competition-player-search">Tracked players</Label>
        <Input
          id="competition-player-search"
          name="competition-player-search"
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter tracked players"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-scout-subtle">
          Selected players join immediately. {props.selected.length.toString()}{" "}
          of {props.cap.toString()} selected.
        </p>
        {loadedPlayerIds.length > 0 && (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                const merged = [
                  ...new Set([...props.selected, ...loadedPlayerIds]),
                ].slice(0, props.cap);
                props.onChange(merged);
              }}
            >
              Select all
            </Button>
            {props.selected.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  props.onChange([]);
                }}
              >
                Clear
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-border p-2">
        {players.isLoading && (
          <p className="p-2 text-sm text-scout-subtle">Loading players…</p>
        )}
        {players.data?.items.map((player) => {
          const playerId = PlayerIdSchema.parse(player.id);
          const checked = selectedIds.has(playerId);
          const atCap = !checked && props.selected.length >= props.cap;
          return (
            <label
              key={playerId}
              className="flex cursor-pointer items-center gap-3 rounded p-2 text-sm hover:bg-scout-hover"
            >
              <input
                name={props.name}
                type="checkbox"
                value={playerId.toString()}
                className="size-6 shrink-0"
                checked={checked}
                disabled={atCap}
                onBlur={props.onBlur}
                onChange={(event) => {
                  props.onChange(
                    event.target.checked
                      ? [...props.selected, playerId]
                      : props.selected.filter((id) => id !== playerId),
                  );
                }}
              />
              <span>{player.alias}</span>
            </label>
          );
        })}
        {!players.isLoading && players.data?.items.length === 0 && (
          <p className="p-2 text-sm text-scout-subtle">
            No tracked players match this search.
          </p>
        )}
      </div>
    </div>
  );
}
