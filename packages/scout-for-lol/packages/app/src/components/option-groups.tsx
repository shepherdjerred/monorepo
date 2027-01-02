/** A native select's headed runs of options. */
export function OptionGroups(props: {
  groups?:
    | readonly {
        label: string;
        options: readonly { value: string; label: string }[];
      }[]
    | undefined;
}) {
  return props.groups?.map((group) => (
    <optgroup key={group.label} label={group.label}>
      {group.options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </optgroup>
  ));
}
