import type { SideGroup } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import type { TownsResponse } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** Every town, then the lists that aren't towns. */
export function townsNav(data: TownsResponse | undefined): SideGroup[] {
  const towns = data?.towns.filter(({ kind }) => kind === "town") ?? [];
  const camps = (data?.towns.length ?? 0) - towns.length;
  const plots =
    data?.plotOwners.reduce((sum, owner) => sum + owner.plots, 0) ?? 0;
  const more = [
    ...(camps > 0
      ? [{ href: "/towns?show=camps", label: "Camps", value: formatInt(camps) }]
      : []),
    ...(plots > 0
      ? [
          {
            href: "/towns#plots",
            label: "Creative plots",
            value: formatInt(plots),
          },
        ]
      : []),
  ];
  return [
    {
      links: [
        { href: "/towns", label: "All towns" },
        ...towns.map(({ name, claims }) => ({
          href: `/towns/${encodeURIComponent(name)}`,
          label: name,
          value: formatInt(claims),
        })),
      ],
    },
    ...(more.length > 0 ? [{ label: "More", links: more }] : []),
  ];
}
