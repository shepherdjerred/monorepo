import { fighterGuide as guide } from "./fighter-guide-types.ts";

// Fighters that can change form or swap the fighter during a match.
export const brawlFormGuides = {
  3: guide(
    ["Charge Shot", "Missile", "Screw Attack", "Bomb"],
    "Vary your horizontal path with Bomb, then use a nearby aerial grapple or Screw Attack for height.",
    [
      "sideSpecial",
      "grab",
      "Advance with a missile and grab if they stop to shield.",
    ],
    [
      "upSpecial",
      "upAir",
      "Use Screw Attack after shielding an unsafe approach and follow only if you stay in range.",
    ],
  ),
  4: guide(
    ["Paralyzer", "Plasma Whip", "Plasma Wire", "Flip Jump"],
    "Use Flip Jump to gain height and move inward. Aim Plasma Wire or Plasma Whip at a reachable ledge.",
    [
      "neutralSpecial",
      "grab",
      "Grab if a close Paralyzer shot leaves the opponent stunned in front of you.",
    ],
    [
      "downSmash",
      "upAir",
      "Jump after the stun while the opponent is close enough to catch above you.",
    ],
  ),
  12: guide(
    ["Fire Breath", "Flying Slam", "Whirling Fortress", "Bowser Bomb"],
    "Use the double jump for height and Whirling Fortress for the last horizontal stretch.",
    [
      "upSpecial",
      "upAir",
      "Whirl out of shield, then chase upward only if the opponent remains near you.",
    ],
    [
      "forwardAir",
      "grab",
      "Land close to a shielding opponent and surprise them with a grab.",
    ],
  ),
  14: guide(
    ["Nayru’s Love", "Din’s Fire", "Farore’s Wind", "Transform"],
    "Aim Farore’s Wind at the ledge. Start the teleport where an edgeguard is unlikely to hit its wind-up.",
    [
      "forwardTilt",
      "forwardAir",
      "Catch a nearby jump and aim the lightning kick at the end of your foot.",
    ],
    [
      "sideSpecial",
      "forwardTilt",
      "Follow a close Din’s Fire hit if the opponent lands in front of you.",
    ],
  ),
  15: guide(
    ["Needle Storm", "Chain", "Vanish", "Transform"],
    "Save air drift for horizontal distance and aim Vanish toward the ledge.",
    [
      "forwardTilt",
      "upTilt",
      "Mix high and forward pokes against a nearby opponent at low damage.",
    ],
    [
      "neutralSpecial",
      "dashAttack",
      "Follow a needle hit when it holds a grounded opponent long enough to get close.",
    ],
  ),
  23: guide(
    ["Chomp", "Wario Bike", "Corkscrew", "Wario Waft"],
    "Use the bike for distance and jump off before Corkscrew. A charged Waft is another source of height.",
    [
      "forwardAir",
      "neutralSpecial",
      "After landing the poke, use Chomp if the opponent responds with a shield.",
    ],
    [
      "upAir",
      "downSpecial",
      "At high Waft charge, follow when they remain just above you.",
    ],
  ),
  29: guide(
    ["Flamethrower", "Rock Smash", "Fly", "Pokémon Change"],
    "Use Charizard's air jumps or glide for distance and save Fly for a final rise.",
    [
      "downThrow",
      "upAir",
      "Follow the launch if you have enough time to get under their drift.",
    ],
    [
      "neutralSpecial",
      "forwardTilt",
      "Stop the flame stream and swing the tail if they remain just outside grab range.",
    ],
  ),
  31: guide(
    ["Water Gun", "Withdraw", "Waterfall", "Pokémon Change"],
    "Use your jump for distance and Waterfall from below the ledge. Withdraw can cover a gap when you have room.",
    [
      "upThrow",
      "upAir",
      "Chase a low launch that stays over you after the throw.",
    ],
    [
      "forwardTilt",
      "dashAttack",
      "Run after a grounded opponent who pulls back after the poke.",
    ],
  ),
  33: guide(
    ["Bullet Seed", "Razor Leaf", "Vine Whip", "Pokémon Change"],
    "Keep your air jump until Vine Whip can latch to a free ledge. Approach from close enough for the tether.",
    [
      "sideSpecial",
      "grab",
      "Advance behind Razor Leaf and grab a grounded opponent who shields.",
    ],
    [
      "upTilt",
      "upAir",
      "Use the overhead burst when the first hit leaves them just above you.",
    ],
  ),
  44: guide(
    ["Fire Breath", "Flying Slam", "Whirling Fortress", "Bowser Bomb"],
    "Use your air jump and Whirling Fortress. Check your spacing before the transformation expires.",
    [
      "neutralSpecial",
      "forwardSmash",
      "Threaten with flames and swing if a nearby opponent commits to an approach.",
    ],
    [
      "forwardTilt",
      "downSmash",
      "Cover a nearby opponent's grounded response instead of chasing near the edge.",
    ],
  ),
  45: guide(
    ["Chomp", "Wario Bike", "Corkscrew", "Wario Waft"],
    "Use your increased air mobility to get back before the form expires. Save Corkscrew for the final rise.",
    [
      "forwardAir",
      "forwardAir",
      "Drift with a nearby opponent and time a second kick while they remain in reach.",
    ],
    [
      "upAir",
      "downSpecial",
      "Try a charged Waft if the opponent stays near right above you.",
    ],
  ),
} as const;
