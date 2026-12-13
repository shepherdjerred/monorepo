import type { InspectionEntry } from "#client/app/inspection.tsx";

const control = {
  title: "Territory control",
  terms: ["territories", "territory", "control", "controls", "controlled"],
  detail:
    "A worker, mech or character controls its territory. A structure controls its territory only when no opponent has a unit there.",
};
const resources = {
  title: "Resources",
  terms: ["resource"],
  detail:
    "Food, wood, metal and oil remain on their territories until spent or carried. You may spend resources on any territory you control.",
  links: [control],
};
const worker = {
  title: "Workers",
  terms: ["worker"],
  detail:
    "Workers produce on their territories. A mech may carry its workers and resources as it moves.",
  links: [resources],
};
const mech = {
  title: "Mechs",
  terms: ["mech"],
  detail:
    "Deploy a mech on a territory with one of your workers to unlock a faction ability. Mechs can transport workers and participate in combat.",
  links: [worker],
};
const mine = {
  title: "Mine",
  detail:
    "This structure gives its owner a private entrance to the tunnel network, even when another faction controls the territory.",
};
const materials: readonly InspectionEntry[] = [
  {
    title: "Food",
    terms: ["grain"],
    detail:
      "Farms produce food. Spend food from territories you control to Enlist a recruit.",
  },
  {
    title: "Wood",
    detail:
      "Forests produce wood. Spend wood from territories you control to Build a structure.",
  },
  {
    title: "Metal",
    detail:
      "Mountains produce metal. Spend metal from territories you control to Deploy a mech.",
  },
  {
    title: "Oil",
    detail:
      "Tundra produces oil. Spend oil from territories you control to Upgrade your player mat.",
  },
].map((entry) => ({ ...entry, links: [control, resources] }));
const glossary: readonly [RegExp, InspectionEntry][] = [
  [
    /end of your turn/i,
    {
      title: "Revealing an objective",
      terms: ["end of your turn"],
      detail:
        "You may reveal a completed objective on your own turn before or after a top-row or bottom-row action. Finish resolving the action, including encounters and combat, first.",
    },
  ],
  [/resource/i, resources],
  ...materials.map((entry): [RegExp, InspectionEntry] => [
    new RegExp([entry.title, ...(entry.terms ?? [])].join("|"), "i"),
    entry,
  ]),
  [/territor|control/i, control],
  [/worker/i, worker],
  [/mech/i, mech],
  [
    /\bTrade\b/,
    {
      title: "Trade",
      detail:
        "Pay 1 coin. Choose two resources for a worker territory, or gain popularity.",
      links: [worker, resources],
    },
  ],
  [
    /\bBolster\b/,
    {
      title: "Bolster",
      detail:
        "Pay 1 coin. Choose power or draw combat cards. Your Monument also grants 1 popularity.",
    },
  ],
  [
    /\bBuild\b/,
    {
      title: "Build",
      detail:
        "Spend wood to place a structure on a territory with one of your workers. A territory can hold only one structure.",
      links: [worker, control],
    },
  ],
  [
    /\bDeploy\b/,
    {
      title: "Deploy",
      detail:
        "Spend metal to place a mech on a territory with your worker. Its faction ability unlocks for your character and mechs.",
      links: [mech, worker],
    },
  ],
  [
    /combat cards?/i,
    {
      title: "Combat cards",
      terms: ["combat card"],
      detail:
        "Add cards to your dial in secret. Each mech and character in the battle allows one card, with an extra card possible through Rusviet’s People's Army.",
      links: [mech],
    },
  ],
  [
    /tunnel/i,
    {
      title: "Tunnel",
      terms: ["tunnels"],
      detail:
        "Any unit may move between two of the six printed tunnels in one step. Your Mine also connects to them, for your units only.",
      links: [mine],
    },
  ],
  [/\bmines?\b/i, mine],
  [
    /structure|mill|armory|monument/i,
    {
      title: "Structures",
      terms: ["structure", "mill", "armory", "monument"],
      detail:
        "Build on a territory with one of your workers. Each territory can have one structure.",
      links: [worker, control],
    },
  ],
  [
    /combat/i,
    {
      title: "Combat",
      detail:
        "When mechs or characters fight, both players secretly choose power and cards. The attacker wins ties.",
      links: [mech],
    },
  ],
  [
    /power/i,
    {
      title: "Power",
      detail:
        "Your combat dial spends up to 7 power. Reaching 16 power earns a star.",
    },
  ],
  [
    /coins?|\$\d/i,
    {
      title: "Coins",
      terms: ["coin"],
      detail:
        "Trade and Bolster each cost 1 coin. Each coin you keep is worth one point at the end.",
    },
  ],
  [
    /stars?/i,
    {
      title: "Stars",
      terms: ["star"],
      detail:
        "Stars mark achievements. The sixth star ends play immediately, then every faction scores.",
    },
  ],
  [
    /produc/i,
    {
      title: "Produce",
      terms: ["production", "produces"],
      detail:
        "Choose worker territories to produce once per worker. A controlled Mill can produce as an extra territory.",
      links: [worker],
    },
  ],
  [
    /popularity/i,
    {
      title: "Popularity",
      detail:
        "At the end of the game your popularity tier determines what each star, territory and pair of resources earns.",
      links: [control, resources],
    },
  ],
  [
    /upgrade/i,
    {
      title: "Upgrades",
      terms: ["upgrade"],
      detail:
        "Move one technology cube from a top-row benefit to a matching bottom-row cost space on your player mat.",
    },
  ],
  [
    /recruit|enlist/i,
    {
      title: "Enlist",
      terms: ["recruit", "recruits"],
      detail:
        "Move a recruit to a one-time bonus on your faction mat. Its player-mat space then grants an ongoing bonus.",
    },
  ],
];
export function ruleLinks(text: string): InspectionEntry[] {
  const amounts = text.match(/\$\d+/g);
  return glossary
    .filter(([pattern]) => pattern.test(text))
    .map(([, entry]) =>
      amounts !== null && entry.title === "Coins"
        ? { ...entry, terms: [...(entry.terms ?? []), ...amounts] }
        : entry,
    );
}
