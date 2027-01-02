import type { DiscordGuildId } from "@scout-for-lol/data";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useDebouncedValue } from "#src/hooks/use-debounced-value.ts";
import { Combobox } from "@scout-for-lol/design-system/components/forms/combobox";

const SNOWFLAKE = /^\d{17,20}$/;

type Member = {
  id: string;
  username: string;
  displayName: string;
  avatar: string;
};

/**
 * Typeahead for picking a Discord guild member. Surfaces matches by
 * username/nickname via `discord.searchMembers`; selecting one sets the
 * Discord user ID. A raw snowflake typed directly is still accepted (so power
 * users can paste an ID even if member search is unavailable).
 *
 * `value` is the selected Discord user ID (or ""). The parent reads it for
 * submission and should disable submit when it's empty.
 */
export function DiscordMemberCombobox(props: {
  guildId: DiscordGuildId;
  value: string;
  onChange: (discordUserId: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  id?: string;
  name?: string;
  required?: boolean;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
}) {
  const trpc = useTRPC();
  const [draft, setDraft] = useState<{
    readonly text: string;
    readonly forValue: string;
  } | null>(null);
  const query =
    draft === null || (props.value.length === 0 && draft.forValue.length > 0)
      ? ""
      : draft.text;
  const debounced = useDebouncedValue(query);

  const search = useQuery(
    trpc.discord.searchMembers.queryOptions(
      { guildId: props.guildId, query: debounced.trim() },
      {
        enabled: debounced.trim().length > 0,
        placeholderData: keepPreviousData,
      },
    ),
  );

  return (
    <Combobox<Member>
      value={query}
      onValueChange={(text) => {
        // Preserve raw-ID entry: a pasted snowflake is a valid value even
        // without selecting a search result.
        const nextValue = SNOWFLAKE.test(text.trim()) ? text.trim() : "";
        setDraft({ text, forValue: nextValue });
        props.onChange(nextValue);
      }}
      // Hide stale results for a superseded query — both while the input is
      // still debouncing (query !== debounced, so the query key hasn't caught
      // up) and while the new request is in flight (keepPreviousData) — so the
      // previous query's members can't be selected for the new search.
      items={
        query.trim() !== debounced.trim() || search.isPlaceholderData
          ? []
          : (search.data ?? [])
      }
      isLoading={search.isFetching}
      getKey={(member) => member.id}
      onSelect={(member) => {
        props.onChange(member.id);
        setDraft({ text: member.displayName, forValue: member.id });
      }}
      disabled={props.disabled}
      placeholder={props.placeholder ?? "Search members or paste a user ID"}
      className={props.className}
      id={props.id}
      name={props.name}
      required={props.required}
      ariaInvalid={props.ariaInvalid}
      ariaDescribedBy={props.ariaDescribedBy}
      renderItem={(member) => (
        <>
          <img
            src={member.avatar}
            alt=""
            width={20}
            height={20}
            className="h-5 w-5 shrink-0 rounded-full"
          />
          <span className="truncate">
            {member.displayName}
            <span className="text-scout-subtle"> @{member.username}</span>
          </span>
        </>
      )}
    />
  );
}
