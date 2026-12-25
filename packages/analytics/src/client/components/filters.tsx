import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Field, Select, type PickerOption } from "@shepherdjerred/console-ui";
import { useTRPC } from "#client/trpc.ts";

export const STAGE_OPTIONS: readonly PickerOption[] = [
  { value: "prod", label: "prod" },
  { value: "beta", label: "beta" },
  { value: "dev", label: "dev" },
  { value: "all", label: "all" },
];

/** Queries registered sites and formats them as picker options with an "All sites" entry. */
export function useSiteOptions(): readonly PickerOption[] {
  const trpc = useTRPC();
  const sites = useQuery(trpc.sites.queryOptions());

  return useMemo<PickerOption[]>(
    () => [
      { value: "", label: "All sites" },
      ...(sites.data?.sites ?? []).map((site) => ({
        value: site.siteKey,
        label: site.siteKey,
      })),
    ],
    [sites.data?.sites],
  );
}

/** Shared site selector wrapped in a labeled toolbar Field. */
export function SiteFilterField({
  siteKey = "",
  options,
  onSiteChange,
}: {
  readonly siteKey: string | undefined;
  readonly options: readonly PickerOption[];
  readonly onSiteChange: (siteKey: string | undefined) => void;
}): React.JSX.Element {
  return (
    <Field label="Site">
      {({ id }) => (
        <Select
          id={id}
          label="Site"
          value={siteKey}
          options={options}
          onValueChange={(next) => {
            onSiteChange(next === "" ? undefined : next);
          }}
        />
      )}
    </Field>
  );
}
