import { brawlFormGuides } from "./brawl-form-guides.ts";
import { fighterGuide as guide } from "./fighter-guide-types.ts";

// Brawl guides use the selection IDs from Arcade's character metadata.
export const brawlGuides = {
  ...brawlFormGuides,
  0: guide(
    ["Fireball", "Cape", "Super Jump Punch", "F.L.U.D.D."],
    "Save your air jump for height and use Super Jump Punch close to the ledge. Cape can stall your fall briefly.",
    [
      "neutralSpecial",
      "grab",
      "Run behind a fireball and grab an opponent who stops to shield.",
    ],
    [
      "upTilt",
      "upAir",
      "Jump after a close tilt while they remain directly above you.",
    ],
  ),
  1: guide(
    ["Giant Punch", "Headbutt", "Spinning Kong", "Hand Slap"],
    "Start Spinning Kong high enough to reach the ledge. Use its distance to travel sideways.",
    [
      "sideSpecial",
      "neutralSpecial",
      "Release a stored Giant Punch if Headbutt buries the opponent and they are within reach.",
    ],
    [
      "upThrow",
      "upAir",
      "Use cargo up throw and chase a low-damage opponent who stays overhead.",
    ],
  ),
  2: guide(
    ["Hero’s Bow", "Gale Boomerang", "Spin Attack", "Bomb"],
    "Keep your jump, then choose between Spin Attack near the ledge or the aerial Clawshot from a reachable position.",
    [
      "sideSpecial",
      "forwardTilt",
      "Watch the returning wind and swing when it pulls a grounded opponent toward you.",
    ],
    [
      "downThrow",
      "upAir",
      "Follow their drift after a throw that leaves them in reach.",
    ],
  ),
  5: guide(
    ["Egg Lay", "Egg Roll", "Egg Throw", "Yoshi Bomb"],
    "Use the armored double jump for height and Egg Throw for a little extra lift during your return.",
    [
      "upTilt",
      "upAir",
      "Jump after the pop-up when they remain within tail range.",
    ],
    [
      "upSpecial",
      "forwardAir",
      "Use an egg to cover an offstage route and follow with a headbutt if you have a safe return.",
    ],
  ),
  6: guide(
    ["Inhale", "Hammer", "Final Cutter", "Stone"],
    "Use Kirby's air jumps for distance and save Final Cutter for the final rise to the ledge.",
    [
      "forwardThrow",
      "forwardAir",
      "Try against a low-damage opponent who drifts in front of you.",
    ],
    [
      "upTilt",
      "upAir",
      "Jump and track their drift after a close-range pop-up.",
    ],
  ),
  7: guide(
    ["Blaster", "Fox Illusion", "Fire Fox", "Reflector"],
    "Return sideways with Fox Illusion if you have the height. From below, angle Fire Fox toward the ledge.",
    ["upTilt", "upAir", "Jump after an opponent still close over your head."],
    [
      "neutralSpecial",
      "dashAttack",
      "Condition the opponent with lasers, then dash in when they give up ground or stop shielding.",
    ],
  ),
  8: guide(
    ["Thunder Jolt", "Skull Bash", "Quick Attack", "Thunder"],
    "Angle Quick Attack toward the ledge and enter a different direction for its second burst.",
    [
      "upThrow",
      "downSpecial",
      "Try Thunder when the opponent is launched into the bolt's path and cannot drift out.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Follow a crawling jolt and grab a grounded opponent who shields.",
    ],
  ),
  9: guide(
    ["Fireball", "Green Missile", "Super Jump Punch", "Luigi Cyclone"],
    "Cover the horizontal gap with Green Missile. Use Super Jump Punch under the ledge, where its vertical rise helps.",
    [
      "downThrow",
      "neutralAir",
      "Jump with the quick kick when the throw keeps them close at low damage.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Follow a fireball and grab if they stay in shield.",
    ],
  ),
  10: guide(
    ["Falcon Punch", "Raptor Boost", "Falcon Dive", "Falcon Kick"],
    "Keep your air jump and come back from below with Falcon Dive. An aerial Raptor Boost is a commitment.",
    [
      "dashAttack",
      "upAir",
      "Chase the launch only when they stay in front of you.",
    ],
    [
      "downThrow",
      "upAir",
      "Read their drift and jump if they remain within reach.",
    ],
  ),
  11: guide(
    ["PK Flash", "PK Fire", "PK Thunder", "PSI Magnet"],
    "Steer PK Thunder around to hit Ness and send yourself toward the stage. Give the projectile room to turn.",
    [
      "sideSpecial",
      "grab",
      "Run in when the fire holds them in place, especially near the edge.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Follow after a close throw if their drift leaves them in front of you.",
    ],
  ),
  13: guide(
    ["Toad", "Peach Bomber", "Peach Parasol", "Vegetable"],
    "Float horizontally before opening the parasol. Use its slow descent to land clear of an edgeguard.",
    [
      "downSpecial",
      "forwardAir",
      "Throw the turnip and float after it if the opponent is pinned in front of you.",
    ],
    [
      "neutralAir",
      "downTilt",
      "Land a low float kick and poke if they stay directly in front of you.",
    ],
  ),
  16: guide(
    ["Ice Shot", "Squall Hammer", "Belay", "Blizzard"],
    "Keep the pair together for Belay. If separated, Squall Hammer and your remaining jump help cover distance.",
    [
      "neutralSpecial",
      "grab",
      "Walk behind the ice blocks and grab if they shield nearby.",
    ],
    [
      "downSpecial",
      "downSmash",
      "Use the hammer follow-up if a close Blizzard keeps them in range.",
    ],
  ),
  19: guide(
    ["Shield Breaker", "Dancing Blade", "Dolphin Slash", "Counter"],
    "Use your jump first to get close to the ledge, then rise quickly with Dolphin Slash.",
    [
      "forwardAir",
      "forwardAir",
      "Land the first slash low and follow with a short hop if they are still near sword-tip range.",
    ],
    [
      "downTilt",
      "forwardSmash",
      "At the edge, watch for a missed recovery or grounded get-up after the poke.",
    ],
  ),
  20: guide(
    ["Chef", "Judge", "Fire", "Oil Panic"],
    "Use Fire for vertical distance and steer the parachute after the rise.",
    [
      "downThrow",
      "forwardTilt",
      "Watch for an opponent who lands without a tech before using the chair.",
    ],
    [
      "neutralAir",
      "upAir",
      "Follow the rise with up air if they stay just above you.",
    ],
  ),
  21: guide(
    ["Blaster", "Falco Phantasm", "Fire Bird", "Reflector"],
    "Choose Phantasm for a horizontal return and Fire Bird for height. Don't spend your jump too early.",
    [
      "downThrow",
      "dashAttack",
      "Dash after a low-damage opponent who falls in front of you.",
    ],
    [
      "neutralSpecial",
      "grab",
      "Close in after a laser if they shield at grab range.",
    ],
  ),
  22: guide(
    ["Warlock Punch", "Flame Choke", "Dark Dive", "Wizard’s Foot"],
    "Save your jump for height and approach the ledge from below with Dark Dive.",
    [
      "sideSpecial",
      "downTilt",
      "After grounded Flame Choke, watch where they tech and kick if they are still in front of you.",
    ],
    [
      "downThrow",
      "upAir",
      "Use the swinging kick when their drift keeps the launch close.",
    ],
  ),
  24: guide(
    ["Mach Tornado", "Drill Rush", "Shuttle Loop", "Dimensional Cape"],
    "Use your air jumps to line up the ledge, then use Shuttle Loop for height and glide to a safe landing.",
    [
      "upAir",
      "upSpecial",
      "Follow after a quick sword hit when the opponent remains directly above you.",
    ],
    [
      "downTilt",
      "dashAttack",
      "Use the running hit to catch an opponent retreating after your grounded poke.",
    ],
  ),
  25: guide(
    ["Palutena’s Arrow", "Angel Ring", "Wings of Icarus", "Mirror Shield"],
    "Use the air jumps before Wings of Icarus and steer toward the ledge during flight.",
    [
      "neutralSpecial",
      "forwardAir",
      "Follow an arrow's hit from a short hop if they are still directly in front of you.",
    ],
    [
      "downThrow",
      "upAir",
      "Chase their drift after a throw that leaves them nearly overhead.",
    ],
  ),
  26: guide(
    ["Pikmin Pluck", "Pikmin Throw", "Pikmin Chain", "Pikmin Order"],
    "Keep Pikmin with you so Pikmin Chain can reach the ledge. More available Pikmin give it more reach.",
    [
      "sideSpecial",
      "grab",
      "Grab an opponent who stops to deal with an attached Pikmin.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Follow up with a nearby aerial when a low-damage opponent stays in front of you.",
    ],
  ),
  27: guide(
    ["PK Freeze", "PK Fire", "PK Thunder", "PSI Magnet"],
    "Use the aerial Rope Snake when close to the ledge, or curve PK Thunder into yourself for a longer return.",
    [
      "sideSpecial",
      "grab",
      "Close the gap after a fireball when they remain grounded nearby.",
    ],
    [
      "downThrow",
      "upAir",
      "Jump after their drift when the throw leaves them directly overhead.",
    ],
  ),
  28: guide(
    ["Peanut Popgun", "Monkey Flip", "Rocketbarrel Boost", "Banana Peel"],
    "Monkey Flip covers distance. Save Rocketbarrel Boost for height and aim carefully as you release.",
    [
      "downSpecial",
      "grab",
      "Pick up and toss the peel first, then grab as a close opponent slips.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Jump after their drift when they remain in reach after the throw.",
    ],
  ),
  35: guide(
    ["Inhale", "Waddle Dee Toss", "Super Dedede Jump", "Jet Hammer"],
    "Use your extra air jumps for distance, then rise near the ledge with Super Dedede Jump.",
    [
      "downThrow",
      "grab",
      "At low damage, try another grab if the opponent remains grounded and within reach.",
    ],
    [
      "sideSpecial",
      "forwardAir",
      "Jump behind the thrown minion when it intercepts a nearby approach.",
    ],
  ),
  36: guide(
    ["Aura Sphere", "Force Palm", "Extreme Speed", "Double Team"],
    "Aim Extreme Speed along a clear route. Steer its arc to align with the ledge.",
    [
      "neutralSpecial",
      "grab",
      "Advance behind a small Aura Sphere and grab if the opponent shields it.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Adjust your jump to the opponent's drift after the throw.",
    ],
  ),
  37: guide(
    ["Eruption", "Quick Draw", "Aether", "Counter"],
    "Use Quick Draw to cover a horizontal gap or Aether to rise close to the ledge. Both require a deliberate line.",
    [
      "jab",
      "grab",
      "Stop the jab string and grab if a close opponent shields.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Jump after the throw only if their drift keeps them in sword range.",
    ],
  ),
  38: guide(
    ["Robo Beam", "Arm Rotor", "Robo Burner", "Gyro"],
    "Use short Robo Burner bursts and your air drift to conserve fuel until you reach the ledge.",
    [
      "downSpecial",
      "grab",
      "Advance behind a fired Gyro and grab a close opponent who shields.",
    ],
    [
      "downThrow",
      "upAir",
      "Meet their drift when the throw leaves them close above you.",
    ],
  ),
  39: guide(
    ["Rollout", "Pound", "Sing", "Rest"],
    "Float back with air jumps and Pound. Sing does not add height, so hold on to a jump for the end.",
    [
      "backAir",
      "backAir",
      "Follow the first hit if you can drift beside them and still return safely.",
    ],
    [
      "sideSpecial",
      "forwardAir",
      "Use an aerial kick if Pound leaves the opponent just ahead of you.",
    ],
  ),
  40: guide(
    ["Hero’s Bow", "Boomerang", "Spin Attack", "Bomb"],
    "Save your jump for height. Choose the nearby ledge tether or Spin Attack from underneath.",
    [
      "sideSpecial",
      "forwardAir",
      "Close in behind a boomerang and swipe when it catches them in jump range.",
    ],
    [
      "downThrow",
      "upAir",
      "Try it after a low-damage throw when their drift stays overhead.",
    ],
  ),
  41: guide(
    ["Blaster", "Wolf Flash", "Fire Wolf", "Reflector"],
    "Wolf Flash travels diagonally; line up the angle before committing. Save Fire Wolf for a shorter directed burst.",
    [
      "neutralSpecial",
      "dashAttack",
      "Run in when a close Blaster hit interrupts an opponent on the ground.",
    ],
    [
      "downThrow",
      "forwardAir",
      "Jump after a low-damage opponent who drifts ahead of you.",
    ],
  ),
  42: guide(
    ["Hand Grenade", "Remote Missile", "Cypher", "C4"],
    "Use Cypher for lift. Steer toward the stage once high enough and keep clear of an opponent intercepting the climb.",
    [
      "neutralSpecial",
      "dashAttack",
      "Throw a grenade to cover a retreat, then run in as they move away from it.",
    ],
    [
      "downThrow",
      "upTilt",
      "Wait for their get-up choice and kick when they rise right next to you.",
    ],
  ),
  43: guide(
    ["Homing Attack", "Spin Dash", "Spring Jump", "Spin Charge"],
    "Save Spring Jump for height and drift toward the ledge. You can still use aerial attacks after the spring.",
    [
      "sideSpecial",
      "forwardAir",
      "Jump out of a close Spin Dash and chase when the opponent stays ahead of you.",
    ],
    [
      "upSpecial",
      "upAir",
      "Use the spring to chase a high opponent when you have room to land safely.",
    ],
  ),
} as const;
