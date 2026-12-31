/** Every React part with made-up content, for the audits and for screenshots. */
import { useState, type ReactNode } from "react";
import {
  BarList,
  Carousel,
  DataTable,
  Panel,
  PinnedMap,
  Select,
  StatTiles,
  Tabs,
  Tooltip,
  TooltipGroup,
  tooltipMark,
  type CarouselSlide,
  type DataSort,
  type MapPin,
} from "#src/react/index.ts";

function picture(body: string, width: number, height: number): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}">${body}</svg>`,
  )}`;
}

const LAND = picture(
  '<rect width="160" height="104" fill="#28536b"/><path d="M8 20q40-24 80-8t64 4v70q-50 24-90 8T8 84z" fill="#4c7a45"/><path d="M60 40q20-14 40 2t-8 30-32-32z" fill="#8f8a6a"/>',
  160,
  104,
);
const SKY = picture(
  '<rect width="120" height="40" fill="#7aa9c9"/><path d="M0 30l20-14 16 10 22-20 24 20 14-8 24 14v8H0z" fill="#dbe9ee"/>',
  120,
  40,
);

function Gem({ color }: { readonly color: string }): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 8 8">
      <path d="M2 1h4l2 2-4 4-4-4z" fill={color} />
    </svg>
  );
}

const SLIDES: readonly CarouselSlide[] = [
  {
    id: "vigil",
    title: "Winter Vigil is on until Jan 1",
    text: "Open today's door and find the Lost Presents. You've already lit the Vigil together, with 1,568 lights.",
    image: SKY,
    icon: <Gem color="#bfe6ff" />,
    action: { label: "See the event", href: "#event" },
  },
  {
    id: "forge",
    title: "MossyLantern forged a tier IV sword",
    text: "The first one this season.",
    image: LAND,
    action: { label: "See the forge", href: "#forge" },
  },
  { id: "busy", title: "Our busiest day yet", text: "48 players joined." },
];

const PINS: readonly MapPin[] = [
  {
    id: "oak",
    x: -4800,
    y: 1100,
    label: "Oakmere",
    detail: "93 chunks",
    href: "#oakmere",
    icon: <Gem color="#92d0ad" />,
  },
  {
    id: "far",
    x: 6700,
    y: -300,
    label: "Fernhollow",
    detail: "86 chunks",
    href: "#fernhollow",
  },
  {
    id: "camp",
    x: 2000,
    y: 2600,
    label: "CobbleFox's camp",
    detail: "16 chunks",
    kind: "dot",
    color: "#e8a33d",
  },
  {
    id: "tower",
    x: -1500,
    y: -3000,
    label: "Tower I4 at -998, -566",
    kind: "badge",
    badge: "I4",
  },
];

type Town = {
  readonly name: string;
  readonly owner: string;
  readonly members: number;
  readonly land: number;
};
const TOWNS: readonly Town[] = [
  { name: "Oakmere", owner: "MossyLantern", members: 7, land: 93 },
  { name: "Fernhollow", owner: "CobbleFox", members: 4, land: 86 },
  { name: "Saltmarsh", owner: "PixelHeron", members: 2, land: 28 },
];

export function TownTable(): ReactNode {
  const [sort, setSort] = useState<DataSort>({
    column: "land",
    direction: "descending",
  });
  const key = sort.column === "members" ? "members" : "land";
  const sign = sort.direction === "ascending" ? 1 : -1;
  return (
    <DataTable
      caption="Towns"
      rows={TOWNS.toSorted((a, b) => sign * (a[key] - b[key]))}
      rowKey={(town) => town.name}
      sort={sort}
      onSort={setSort}
      columns={[
        {
          key: "rank",
          header: "Rank",
          hideHeader: true,
          cell: (_, index) => index + 1,
        },
        {
          key: "name",
          header: "Name",
          rowHeader: true,
          cell: (town) => <a href={`#${town.name}`}>{town.name}</a>,
        },
        { key: "owner", header: "Owner", cell: (town) => town.owner },
        {
          key: "members",
          header: "Members",
          align: "end",
          sortable: "descending",
          cell: (town) => town.members,
        },
        {
          key: "land",
          header: "Land",
          align: "end",
          sortable: "descending",
          cell: (town) => `${String(town.land)} chunks`,
        },
      ]}
    />
  );
}

export function WorldSelect(): ReactNode {
  const [world, setWorld] = useState<"all" | "frontier" | "nether">("all");
  return (
    <Select
      label="World"
      value={world}
      onChange={setWorld}
      options={[
        { value: "all", label: "Every world" },
        {
          label: "Survival",
          options: [
            {
              value: "frontier",
              label: "Frontier",
              detail: "41 camps",
              icon: <Gem color="#4c9a5b" />,
            },
            {
              value: "nether",
              label: "The Nether",
              icon: <Gem color="#c0503a" />,
            },
          ],
        },
      ]}
    />
  );
}

export function GameTabs(): ReactNode {
  const [tab, setTab] = useState<"matches" | "maps" | "bots">("matches");
  return (
    <Tabs
      label="Games"
      current={tab}
      onChange={setTab}
      items={[
        { id: "matches", label: "Matches" },
        { id: "maps", label: "Maps" },
        { id: "bots", label: "Bots" },
      ]}
    >
      <p style={{ marginInline: 20 }}>Showing {tab}.</p>
    </Tabs>
  );
}

export function Highlights(): ReactNode {
  return (
    <Carousel
      label="Highlights"
      slides={SLIDES}
      summary={
        <>
          <span>
            <b>166</b> players this week
          </span>
          <span>
            <b>48</b> new faces
          </span>
        </>
      }
    />
  );
}

export function TownMap(): ReactNode {
  return (
    <PinnedMap
      src={LAND}
      alt="The Frontier from above, with towns and camps"
      bounds={{ left: -8000, top: -5200, width: 16_000, height: 10_400 }}
      pins={PINS}
      outlines={[
        {
          id: "oakmere",
          rings: [
            [
              [-5600, 400],
              [-3600, 400],
              [-3600, 2000],
              [-5600, 2000],
            ],
          ],
        },
      ]}
    />
  );
}

const HOURS = [2, 5, 9, 4, 7];

export function HoursChart(): ReactNode {
  return (
    <TooltipGroup label="Hours played each day">
      <svg viewBox="0 0 100 30" width="100%" height="90">
        {HOURS.map((hours, index) => (
          <rect
            // Bars never move, so their place identifies them.
            key={`day-${String(index)}`}
            {...tooltipMark(`Day ${String(index + 1)}: ${String(hours)} hours`)}
            x={index * 20 + 2}
            y={30 - hours * 3}
            width="16"
            height={hours * 3}
            fill="var(--storm-accent)"
          />
        ))}
      </svg>
    </TooltipGroup>
  );
}

export function Gallery(): ReactNode {
  return (
    <main style={{ maxWidth: 1150, marginInline: "auto", padding: 10 }}>
      <h1>React parts</h1>
      <Highlights />
      <div style={{ height: 16 }} />
      <Panel
        title="Where people live"
        note="Pick a town to open it"
        action={<a href="#towns">See all</a>}
        flush
      >
        <TownMap />
        <Tabs
          label="Player sections"
          current="overview"
          items={[
            { id: "overview", label: "Overview", href: "#overview" },
            { id: "perks", label: "Perks", href: "#perks" },
            { id: "sessions", label: "Sessions", href: "#sessions" },
            { id: "progress", label: "Progress", href: "#progress" },
            { id: "fighting", label: "Fighting", href: "#fighting" },
          ]}
        />
      </Panel>
      <Panel>
        <StatTiles
          items={[
            {
              key: "land",
              value: "86",
              label: "chunks, 2nd of 8",
              icon: <Gem color="#4c9a5b" />,
            },
            {
              key: "members",
              value: "7",
              label: "members",
              note: "1st on the server",
              icon: <Gem color="#c0503a" />,
              href: "#members",
            },
            { key: "power", value: "3,670", label: "combined skill power" },
          ]}
        />
      </Panel>
      <Panel
        variant="minor"
        title="Most visited this week"
        action={
          <Tooltip content="Made-up numbers. The server doesn't collect this yet.">
            Sample data
          </Tooltip>
        }
      >
        <BarList
          ranked
          rows={[
            {
              key: "oak",
              label: "Oakmere",
              value: 64,
              href: "#oakmere",
              icon: <Gem color="#92d0ad" />,
            },
            { key: "far", label: "Fernhollow", value: 41 },
            { key: "salt", label: "Saltmarsh", value: 0, display: "none" },
          ]}
        />
      </Panel>
      <Panel variant="minor" title="Hours played">
        <HoursChart />
      </Panel>
      <Panel variant="minor" title="Towns" action={<a href="#more">More</a>}>
        <WorldSelect />
        <TownTable />
      </Panel>
      <Panel title="Games" flush>
        <GameTabs />
      </Panel>
    </main>
  );
}
