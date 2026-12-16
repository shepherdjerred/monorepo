import { Combobox } from "@shepherdjerred/console-ui";
import { useTRPCClient } from "#client/data/api.ts";
import { StateIcon } from "#client/ui/icons.tsx";

/**
 * A field that finds an issue by identifier or words of its title, through
 * `search.query`, on console-ui's free-text `Combobox`. What is typed stays the
 * value, so an identifier typed in full needs no pick; choosing a result
 * fills in its identifier. Used for relation targets, an issue's parent and
 * the issue a forum thread links to.
 */
export function IssueSearchCombobox({
  value,
  onValueChange,
  label,
  placeholder = "Search or type an identifier…",
  exclude = [],
  id,
  onPick,
  autoFocus = false,
}: {
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  placeholder?: string;
  /** Issues that cannot be chosen, such as the issue itself. */
  exclude?: readonly string[];
  id?: string;
  /** A result was chosen, as opposed to text typed. */
  onPick?: (identifier: string) => void;
  autoFocus?: boolean;
}) {
  const client = useTRPCClient();
  return (
    <Combobox
      freeText
      label={label}
      value={value}
      onValueChange={onValueChange}
      placeholder={placeholder}
      promptText="Type an identifier or words from a title"
      emptyText="No matching issues"
      autoFocus={autoFocus}
      {...(id === undefined ? {} : { id })}
      {...(onPick === undefined ? {} : { onPick })}
      loadOptions={async (query, signal) => {
        if (query === "") return [];
        const found = await client.search.query.query({ query }, { signal });
        return found.items
          .filter(({ identifier }) => !exclude.includes(identifier))
          .map((item) => ({
            value: item.identifier,
            label: `${item.identifier} ${item.title}`,
            icon: <StateIcon type={item.state.type} color={item.state.color} />,
          }));
      }}
    />
  );
}
