import { fighterGuide as guide } from "./fighter-guide-types.ts";

// Ordered by Melee's CharacterKind, the same selection IDs as Arcade metadata.
export const meleeGuides = {
  0: guide(
    ["Falcon Punch", "Raptor Boost", "Falcon Dive", "Falcon Kick"],
    "Save your double jump and approach the ledge from below with Falcon Dive.",
    [
      "downThrow",
      "upAir",
      "Jump after the throw while they are still close overhead.",
    ],
    [
      "upAir",
      "forwardAir",
      "Drift toward their landing path and aim to meet them with the early knee.",
    ],
  ),
  1: guide(
    ["Giant Punch", "Headbutt", "Spinning Kong", "Hand Slap"],
    "Start Spinning Kong early if you need horizontal distance. Its vertical lift is limited.",
    [
      "upThrow",
      "upAir",
      "Use the upward cargo throw and jump after a low-damage opponent.",
    ],
    [
      "backAir",
      "backAir",
      "Try a second kick if the first leaves them beside you offstage.",
    ],
  ),
  2: guide(
    ["Blaster", "Fox Illusion", "Fire Fox", "Reflector"],
    "Choose Fox Illusion for a quick horizontal return. Angle Fire Fox toward the ledge if you are lower.",
    [
      "upThrow",
      "upAir",
      "Jump after the throw and line up both hits based on their drift.",
    ],
    [
      "neutralAir",
      "downSpecial",
      "Land a late aerial close enough to follow with Reflector.",
    ],
  ),
  3: guide(
    ["Chef", "Judge", "Fire", "Oil Panic"],
    "Save a jump to adjust sideways, then use Fire for height under the ledge.",
    [
      "downThrow",
      "upAir",
      "Chase upward if the throw keeps the opponent near you.",
    ],
    [
      "neutralAir",
      "forwardTilt",
      "Try the tilt after landing if the aerial has left them within reach.",
    ],
  ),
  4: guide(
    ["Inhale", "Hammer", "Final Cutter", "Stone"],
    "Use your air jumps to get level with the stage. Use Final Cutter only once its rising arc can reach.",
    ["upTilt", "upAir", "Catch a low-damage opponent directly above you."],
    [
      "forwardAir",
      "jab",
      "Land a late hit and jab if they land immediately in front of you.",
    ],
  ),
  5: guide(
    ["Fire Breath", "Koopa Klaw", "Whirling Fortress", "Bowser Bomb"],
    "Use your jump for height. Whirling Fortress is better for covering the last stretch sideways.",
    [
      "forwardAir",
      "forwardTilt",
      "Land near the opponent and tilt if the swipe leaves them grounded.",
    ],
    [
      "upSpecial",
      "upAir",
      "Use grounded Whirling Fortress on an unsafe approach and read where they fall.",
    ],
  ),
  6: guide(
    ["Bow", "Boomerang", "Spin Attack", "Bomb"],
    "Use the aerial grab near a wall or Spin Attack near ledge height. Save your jump until you need height.",
    [
      "sideSpecial",
      "forwardAir",
      "Follow a boomerang hit with a short-hop swipe if it stops their approach.",
    ],
    [
      "downThrow",
      "upAir",
      "Aim the follow-up where the opponent drifts after the throw.",
    ],
  ),
  7: guide(
    ["Fireball", "Green Missile", "Super Jump Punch", "Luigi Cyclone"],
    "Use Green Missile to close a horizontal gap, then use Super Jump Punch under the ledge.",
    [
      "neutralAir",
      "upTilt",
      "Use the late kick close to the ground, then catch an opponent still above you.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Try it near the edge if their drift keeps them at forward-air height.",
    ],
  ),
  8: guide(
    ["Fireball", "Cape", "Super Jump Punch", "Mario Tornado"],
    "Keep your air jump for height, then use Super Jump Punch from below the ledge.",
    [
      "downThrow",
      "upAir",
      "Follow them above you at low damage if their drift stays close.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Follow a bouncing fireball and grab an opponent who shields it.",
    ],
  ),
  9: guide(
    ["Shield Breaker", "Dancing Blade", "Dolphin Slash", "Counter"],
    "Save your jump to get closer horizontally. Use Dolphin Slash under the ledge for the final rise.",
    [
      "upThrow",
      "upAir",
      "Follow their drift; this is easiest against fast fallers at lower damage.",
    ],
    [
      "forwardAir",
      "forwardAir",
      "Land the first swipe low, then jump and space the next sword tip.",
    ],
  ),
  10: guide(
    ["Shadow Ball", "Confusion", "Teleport", "Disable"],
    "Jump first, then aim Teleport toward the ledge. The move has no hitbox to clear an edgeguard.",
    [
      "downTilt",
      "upAir",
      "Jump after a close-range tail hit that launches them just overhead.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Pressure with a small Shadow Ball and grab if they shield the projectile.",
    ],
  ),
  11: guide(
    ["PK Flash", "PK Fire", "PK Thunder", "PSI Magnet"],
    "Leave space around yourself and steer the PK Thunder ball into Ness so the impact sends you toward the stage.",
    [
      "sideSpecial",
      "grab",
      "Run up for a grab if PK Fire traps the opponent nearby.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Jump toward their escape path if they remain in reach after the throw.",
    ],
  ),
  12: guide(
    ["Toad", "Peach Bomber", "Peach Parasol", "Vegetable"],
    "Float toward the stage, then open the parasol for height and a controlled descent.",
    [
      "downSpecial",
      "forwardAir",
      "Throw the turnip toward an approach and float into a swipe if it hits.",
    ],
    [
      "neutralAir",
      "downSmash",
      "Use a low float aerial and land near an opponent who stays grounded.",
    ],
  ),
  13: guide(
    ["Thunder Jolt", "Skull Bash", "Quick Attack", "Thunder"],
    "Aim the first Quick Attack burst, then point in a different direction for the second.",
    [
      "upThrow",
      "upAir",
      "Jump after a low-damage opponent and meet their drift with the tail.",
    ],
    [
      "upSmash",
      "downSpecial",
      "Call Thunder when the launch stays in the bolt's vertical path.",
    ],
  ),
  14: guide(
    ["Ice Shot", "Squall Hammer", "Belay", "Blizzard"],
    "Keep both climbers nearby for Belay. If separated, use your jump and Squall Hammer to move sideways.",
    [
      "neutralSpecial",
      "grab",
      "Walk behind the ice blocks and grab a grounded opponent who shields.",
    ],
    [
      "downSpecial",
      "downSmash",
      "At close range, press a Blizzard hit before the opponent can escape.",
    ],
  ),
  15: guide(
    ["Rollout", "Pound", "Sing", "Rest"],
    "Use your air jumps and Pound for distance. Save a jump for height because Sing does not lift you.",
    [
      "upThrow",
      "downSpecial",
      "Look for an overlap against a fast faller at low damage; Rest is punishable if it misses.",
    ],
    [
      "backAir",
      "backAir",
      "Repeat the kick if you can drift alongside the opponent before they recover.",
    ],
  ),
  16: guide(
    ["Charge Shot", "Missile", "Screw Attack", "Bomb"],
    "Use Bomb and aerial drift to vary your approach. Use the aerial grapple near a wall or Screw Attack under the ledge.",
    [
      "sideSpecial",
      "neutralSpecial",
      "Follow a missile with a stored Charge Shot if the line stays clear.",
    ],
    [
      "downTilt",
      "upAir",
      "Jump after the grounded blast if they rise directly over you.",
    ],
  ),
  17: guide(
    ["Egg Lay", "Egg Roll", "Egg Throw", "Yoshi Bomb"],
    "Keep your double jump until you need height. In Melee, Egg Throw does not lift Yoshi.",
    [
      "upTilt",
      "upAir",
      "Jump into a tail hit if they are still above you at low damage.",
    ],
    [
      "upSpecial",
      "forwardAir",
      "Cover the return with an egg, then aim the headbutt at their chosen height.",
    ],
  ),
  18: guide(
    ["Nayru’s Love", "Din’s Fire", "Farore’s Wind", "Transform"],
    "Aim Farore’s Wind at the ledge and account for the wind-up. If you transform, switch to Sheik's recovery.",
    [
      "downThrow",
      "forwardAir",
      "Aim the tip of the kick where they drift after the throw.",
    ],
    [
      "upTilt",
      "upAir",
      "Pursue upward when the tilt leaves them in range of the overhead burst.",
    ],
  ),
  19: guide(
    ["Needle Storm", "Chain", "Vanish", "Transform"],
    "Get close with your air jump, then aim Vanish toward the ledge during its wind-up.",
    [
      "downThrow",
      "forwardAir",
      "Read the opponent's drift and meet them with an early swipe.",
    ],
    [
      "forwardTilt",
      "forwardAir",
      "Use the quick swipe if the tilt pops them just above and in front of you.",
    ],
  ),
  20: guide(
    ["Blaster", "Falco Phantasm", "Fire Bird", "Reflector"],
    "Use Phantasm when level with the ledge. Fire Bird has a short reach, so preserve your jump.",
    [
      "downAir",
      "downSpecial",
      "Land a close aerial hit and use Reflector before they move out of reach.",
    ],
    [
      "downSpecial",
      "downAir",
      "Jump and track the launch before bringing the next aerial down.",
    ],
  ),
  21: guide(
    ["Fire Bow", "Boomerang", "Spin Attack", "Bomb"],
    "Use the aerial grab when a wall is reachable. Save Spin Attack for a lift from near the ledge.",
    [
      "sideSpecial",
      "forwardAir",
      "Move with the boomerang and follow if it leaves them at your jump height.",
    ],
    ["downThrow", "upAir", "Follow when their launch stays over your head."],
  ),
  22: guide(
    ["Megavitamins", "Super Sheet", "Super Jump Punch", "Dr. Tornado"],
    "Use your air jump late. Super Jump Punch covers the last rise when you are already close to the ledge.",
    [
      "downThrow",
      "forwardAir",
      "Use it when the throw leaves them drifting in front of you.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Follow a pill and grab if the opponent stops to shield it.",
    ],
  ),
  23: guide(
    ["Flare Blade", "Double-Edge Dance", "Blazer", "Counter"],
    "Travel toward the stage before starting Blazer so its short rise reaches the ledge.",
    [
      "downTilt",
      "forwardAir",
      "Follow a close poke if the launch carries them in front of you.",
    ],
    [
      "jab",
      "forwardTilt",
      "Keep the opponent close to the hilt and tilt if they remain grounded.",
    ],
  ),
  24: guide(
    ["Thunder Jolt", "Skull Bash", "Agility", "Thunder"],
    "Steer both Agility bursts toward the ledge. Save electrical attacks for when the self-damage is worth the trade.",
    [
      "upThrow",
      "upAir",
      "Move beneath their low-damage launch before the jumping tail hit.",
    ],
    [
      "upSmash",
      "downSpecial",
      "Try Thunder if the upward launch lines up with the descending bolt.",
    ],
  ),
  25: guide(
    ["Warlock Punch", "Gerudo Dragon", "Dark Dive", "Wizard’s Foot"],
    "Use your double jump for height and Dark Dive once you are below and close to the ledge.",
    [
      "downThrow",
      "upAir",
      "Follow the opponent's drift with the swinging kick when they are still low enough.",
    ],
    [
      "upAir",
      "backAir",
      "Try the back kick if they drift behind you and stay within reach.",
    ],
  ),
} as const;
