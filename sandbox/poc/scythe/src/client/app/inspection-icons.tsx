import { useAssets } from "./asset-context.tsx";
import {
  Anvil,
  Bolt,
  Castle,
  Cog,
  Coins,
  Droplet,
  Factory,
  Flag,
  Footprints,
  Heart,
  House,
  Landmark,
  Mountain,
  Pickaxe,
  Shield,
  Sparkles,
  Sprout,
  Star,
  Swords,
  Tractor,
  Trees,
  UserRound,
  UserRoundPlus,
  Waves,
  Waypoints,
  Wheat,
  Wind,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";

// Actions with ordinary verb meanings (move a cube, build a network) are
// illustrated only when written as action names.
const symbols: readonly [string, string, LucideIcon][] = [
  ["food|grain", "food", Wheat],
  ["wood", "wood", Trees],
  ["metal", "metal", Anvil],
  ["oil", "oil", Droplet],
  ["coins?", "coin", Coins],
  ["power", "power", Bolt],
  ["popularity", "popularity", Heart],
  ["combat cards?", "combat_card", Swords],
  ["stars?", "star", Star],
  ["workers?", "worker", UserRound],
  ["mechs?", "mech", Tractor],
  ["characters?", "character", Flag],
  ["recruits?|Enlist", "recruit", UserRoundPlus],
  ["Move", "move", Footprints],
  ["Trade", "trade_wheel", Waypoints],
  ["Upgrades?", "upgrade_gear", Cog],
  ["Build", "build_house", House],
  ["Deploy", "mech", Tractor],
  ["Bolster", "power", Shield],
  ["Produce", "printed-production", Sprout],
  ["encounter tokens?|encounters?", "encounter", Sparkles],
  ["Factory", "factory", Factory],
  ["tunnels?", "tunnel", Mountain],
  ["mills?", "mill", Wind],
  ["mines?", "mine", Pickaxe],
  ["monuments?", "monument", Landmark],
  ["armor(?:y|ies)", "armory", Castle],
  ["objectives?", "objective", Flag],
  ["lakes?", "lake", Waves],
];
const dictionary = symbols.map(([words, asset, fallback]) => ({
  asset,
  fallback,
  match: new RegExp("^(?:" + words + ")$", "i"),
}));
const vocabulary = new RegExp(
  "\\b(?:" + symbols.map(([words]) => words).join("|") + ")\\b",
  "gi",
);

function TermIcon({
  asset,
  fallback,
}: {
  asset: string;
  fallback: LucideIcon;
}) {
  const { getAssetUrl } = useAssets();
  if (asset === "printed-production") {
    const mat = getAssetUrl("physical_mats/player_industrial");
    if (mat !== null)
      return (
        <span
          className="inspection-inline-icon inspection-produce-icon"
          aria-hidden="true"
          style={{ backgroundImage: `url("${mat}")` }}
        />
      );
  } else {
    const url = getAssetUrl("icons/" + asset);
    if (url !== null)
      return <img className="inspection-inline-icon" src={url} alt="" />;
  }
  const Fallback = fallback;
  return <Fallback className="inspection-inline-icon" aria-hidden="true" />;
}

export function IllustratedText({ text }: { text: string }) {
  const parts = [];
  let start = 0;
  for (const match of text.matchAll(vocabulary)) {
    const [word] = match;
    const symbol = dictionary.find((item) => item.match.test(word));
    if (!symbol || /^(?:move|build|trade|deploy|bolster|produce)$/.test(word))
      continue;
    parts.push(
      <Fragment key={match.index}>
        {text.slice(start, match.index)}
        <span className="inspection-symbol-word">
          <TermIcon asset={symbol.asset} fallback={symbol.fallback} />
          {word}
        </span>
      </Fragment>,
    );
    start = match.index + word.length;
  }
  return (
    <>
      {parts}
      {text.slice(start)}
    </>
  );
}
