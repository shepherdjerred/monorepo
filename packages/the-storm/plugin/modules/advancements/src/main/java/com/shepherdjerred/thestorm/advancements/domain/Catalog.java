package com.shepherdjerred.thestorm.advancements.domain;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The Storm advancement tabs. The JSON files under {@code datapacks/quiet-iron-pick} match this
 * list. They share that pack with the quiet iron-pick override.
 */
public final class Catalog {

  public static final String NAMESPACE = "thestorm";

  // Assigned before ALL. Class init calls build(), and build() reads these numerals and titles.
  private static final String[] ROMAN = {"I", "II", "III", "IV", "V"};
  private static final Map<String, String[]> SKILL_TITLES = skillTitlesMap();

  private static final List<AdvancementDef> ALL = List.copyOf(validate(build()));

  private Catalog() {}

  public static List<AdvancementDef> all() {
    return ALL;
  }

  private static List<AdvancementDef> build() {
    var out = new ArrayList<AdvancementDef>();
    root(
        out,
        "a_survival",
        new Copy("The Storm", "Homes, quests, towns, and storm gear.", "minecraft:lightning_rod"),
        "minecraft:block/deepslate");
    child(
        out,
        "a_survival/home",
        "a_survival",
        new Copy("Spawn set", "Save a home.", "minecraft:red_bed"));
    child(
        out,
        "a_survival/lock",
        "a_survival",
        new Copy("You shall not pass", "Lock a container you own.", "minecraft:iron_door"));
    chain(
        out,
        "a_survival",
        "a_survival/quest",
        new Lines(
            new String[] {"1", "10", "25", "50", "100"},
            new String[] {
              "May the odds", "Journal 3", "Winter is coming", "Allons-y", "The Odyssey"
            },
            new String[] {
              "Finish a story, side, or track quest.",
              "Finish ten story, side, or track quests.",
              "Finish twenty-five story, side, or track quests.",
              "Finish fifty story, side, or track quests.",
              "Finish one hundred story, side, or track quests."
            },
            new String[] {
              "minecraft:writable_book",
              "minecraft:book",
              "minecraft:enchanted_book",
              "minecraft:knowledge_book",
              "minecraft:written_book"
            }));
    child(
        out,
        "a_survival/quest/5",
        "a_survival/quest/1",
        new Copy(
            "A growing journal", "Finish five story, side, or track quests.", "minecraft:book"));
    child(
        out,
        "a_survival/quest/20",
        "a_survival/quest/10",
        new Copy(
            "A seasoned traveller",
            "Finish twenty story, side, or track quests.",
            "minecraft:map"));
    for (var milestone : QuestMilestones.definitions()) {
      child(
          out,
          "a_survival/journal/" + milestone.id(),
          "a_survival",
          new Copy(milestone.title(), milestone.description(), milestone.icon()));
    }
    chain(
        out,
        "a_survival",
        "a_survival/town",
        new Lines(
            new String[] {"settled", "1", "25", "50", "100", "200"},
            new String[] {
              "A faction is born",
              "Land claimed",
              "Power is rising",
              "A second outpost",
              "Wilderness Bound",
              "Beaconator"
            },
            new String[] {
              "Found or join a town.",
              "Claim a chunk.",
              "Claim 25 chunks.",
              "Claim 50 chunks.",
              "Claim 100 chunks.",
              "Claim 200 chunks."
            },
            new String[] {
              "minecraft:oak_door",
              "minecraft:grass_block",
              "minecraft:bricks",
              "minecraft:bell",
              "minecraft:lodestone",
              "minecraft:beacon"
            }));
    chain(
        out,
        "a_survival",
        "a_survival/shard",
        new Lines(
            new String[] {"1", "2", "3", "4", "5"},
            new String[] {
              "Getting an Upgrade", "Acquire Hardware", "Enchanter", "The Beginning.", "Overpowered"
            },
            new String[] {
              "Carry Storm I gear.",
              "Carry Storm II gear.",
              "Carry Storm III gear.",
              "Carry Storm IV gear.",
              "Carry Storm V gear."
            },
            new String[] {
              "minecraft:amethyst_shard",
              "minecraft:prismarine_shard",
              "minecraft:echo_shard",
              "minecraft:nether_star",
              "minecraft:heart_of_the_sea"
            }));
    child(
        out,
        "a_survival/shard_weapon",
        "a_survival",
        new Copy("Storm blade", "Upgrade a weapon with Storm Shards.", "minecraft:diamond_sword"));
    child(
        out,
        "a_survival/shard_armor",
        "a_survival",
        new Copy(
            "Storm armor", "Upgrade armor with Storm Shards.", "minecraft:diamond_chestplate"));
    child(
        out,
        "a_survival/stormforged",
        "a_survival",
        new Copy(
            "Stormforged",
            "Upgrade both a weapon and armor with Storm Shards.",
            "minecraft:nether_star"));
    survivalAdditions(out);

    root(
        out,
        "b_tracks",
        new Copy("Tracks", "The four progression tracks.", "minecraft:experience_bottle"),
        "minecraft:block/bookshelf");
    track(out, "shopkeeper", "Shopkeeper", "minecraft:emerald");
    track(out, "mechanic", "Mechanic", "minecraft:redstone");
    track(out, "spellcaster", "Spellcaster", "minecraft:blaze_powder");
    track(out, "governor", "Governor", "minecraft:golden_helmet");

    root(
        out,
        "c_skills",
        new Copy("Skills", "The twenty skills.", "minecraft:iron_pickaxe"),
        "minecraft:block/stone");
    skill(out, "mining", "Mining", "minecraft:iron_pickaxe");
    skill(out, "woodcutting", "Woodcutting", "minecraft:iron_axe");
    skill(out, "excavation", "Excavation", "minecraft:iron_shovel");
    skill(out, "herbalism", "Herbalism", "minecraft:wheat");
    skill(out, "fishing", "Fishing", "minecraft:fishing_rod");
    skill(out, "swords", "Swords", "minecraft:iron_sword");
    skill(out, "axes", "Axes", "minecraft:diamond_axe");
    skill(out, "archery", "Archery", "minecraft:bow");
    skill(out, "unarmed", "Unarmed", "minecraft:leather");
    skill(out, "acrobatics", "Acrobatics", "minecraft:feather");
    skill(out, "repair", "Repair", "minecraft:anvil");
    skill(out, "taming", "Taming", "minecraft:bone");
    skill(out, "alchemy", "Alchemy", "minecraft:brewing_stand");
    skill(out, "smelting", "Smelting", "minecraft:blast_furnace");
    skill(out, "salvage", "Salvage", "minecraft:gold_block");
    skill(out, "cooking", "Cooking", "minecraft:campfire");
    skill(out, "arcana", "Arcana", "minecraft:enchanting_table");
    skill(out, "exploration", "Exploration", "minecraft:compass");
    skill(out, "seafaring", "Seafaring", "minecraft:trident");
    skill(out, "trading", "Trading", "minecraft:emerald");
    for (var count : new int[] {5, 10, 20}) {
      child(
          out,
          "c_skills/breadth/50_" + count,
          "c_skills",
          new Copy(
              "Broad horizons: " + count,
              "Reach level 50 in " + count + " skills.",
              "minecraft:experience_bottle"));
    }
    child(
        out,
        "c_skills/breadth/250_5",
        "c_skills",
        new Copy("Many talents", "Reach level 250 in five skills.", "minecraft:experience_bottle"));

    root(
        out,
        "d_spells",
        new Copy("Spells", "Spells you have cast.", "minecraft:blaze_rod"),
        "minecraft:block/amethyst_block");
    child(
        out,
        "d_spells/first",
        "d_spells",
        new Copy("I choose you", "Cast a spell.", "minecraft:blaze_rod"));
    for (var count : new int[] {5, 20, 50}) {
      child(
          out,
          "d_spells/variety/" + count,
          "d_spells",
          new Copy(
              "Spell repertoire: " + count,
              "Cast " + count + " distinct spells.",
              "minecraft:enchanted_book"));
    }
    for (var count : new int[] {5, 20}) {
      child(
          out,
          "d_spells/foci/" + count,
          "d_spells",
          new Copy(
              "Spellbinder: " + count,
              "Bind " + count + " distinct spell focuses.",
              "minecraft:blaze_rod"));
    }
    spell(out, "mark", new Copy("A Pokemon Center", "Cast Mark.", "minecraft:compass"));
    spell(out, "recall", new Copy("Teleport", "Cast Recall.", "minecraft:ender_pearl"));
    spell(out, "haste", new Copy("Agility", "Cast Haste.", "minecraft:sugar"));
    spell(out, "firenova", new Copy("Lava Plume", "Cast Fire Nova.", "minecraft:fire_charge"));
    spell(out, "cripple", new Copy("String Shot", "Cast Cripple.", "minecraft:spider_eye"));
    spell(
        out,
        "confusion",
        new Copy("Confuse Ray", "Cast Confusion.", "minecraft:fermented_spider_eye"));
    spell(out, "roar", new Copy("Roar", "Cast Roar.", "minecraft:goat_horn"));
    spell(out, "silence", new Copy("Disable", "Cast Silence.", "minecraft:sculk"));
    spell(out, "dowse", new Copy("Rain Dance", "Cast Dowse.", "minecraft:bucket"));
    spell(out, "cleanse", new Copy("Heal Bell", "Cast Cleanse.", "minecraft:milk_bucket"));
    spell(out, "phase", new Copy("Phantom Force", "Cast Phase.", "minecraft:chorus_fruit"));
    spell(out, "wall", new Copy("Reflect", "Cast Wall.", "minecraft:cobblestone"));
    spell(out, "geyser", new Copy("Water Spout", "Cast Geyser.", "minecraft:prismarine_crystals"));
    spell(out, "stealth", new Copy("Double Team", "Cast Stealth.", "minecraft:phantom_membrane"));
    spell(out, "farm", new Copy("Grassy Terrain", "Cast Farm.", "minecraft:wheat"));
    spell(out, "forcepush", new Copy("Whirlwind", "Cast Force Push.", "minecraft:piston"));
    spell(out, "disarm", new Copy("Knock Off", "Cast Disarm.", "minecraft:shears"));
    spell(out, "shadowstep", new Copy("Shadow Sneak", "Cast Shadow Step.", "minecraft:ender_eye"));
    spell(out, "divine", new Copy("Dowsing Machine", "Cast Divine.", "minecraft:glowstone_dust"));
    spell(out, "leap", new Copy("Bounce", "Cast Leap.", "minecraft:rabbit_foot"));
    spell(out, "dawn", new Copy("Morning Sun", "Cast Dawn.", "minecraft:clock"));
    spell(out, "dusk", new Copy("Moonlight", "Cast Dusk.", "minecraft:candle"));
    spell(out, "freeze", new Copy("Ice Beam", "Cast Freeze.", "minecraft:ice"));
    spell(out, "drainlife", new Copy("Giga Drain", "Cast Drain Life.", "minecraft:ghast_tear"));
    spell(out, "blink", new Copy("Extreme Speed", "Cast Blink.", "minecraft:amethyst_shard"));
    spell(out, "carpet", new Copy("Magnet Rise", "Cast Carpet.", "minecraft:moss_carpet"));
    spell(out, "entomb", new Copy("Sand Tomb", "Cast Entomb.", "minecraft:dirt"));
    spell(out, "purge", new Copy("Luster Purge", "Cast Purge.", "minecraft:glass_bottle"));
    spell(out, "stormcall", new Copy("Thunder", "Cast Storm Call.", "minecraft:lightning_rod"));
    spell(out, "ward", new Copy("Protect", "Cast Ward.", "minecraft:shield"));
    spell(out, "thunderclap", new Copy("Boomburst", "Cast Thunderclap.", "minecraft:breeze_rod"));
    spell(
        out,
        "chainlightning",
        new Copy("Thunderbolt", "Cast Chain Lightning.", "minecraft:iron_chain"));
    // Spells batch 2
    spell(out, "glimmer", new Copy("Flash", "Cast Glimmer.", "minecraft:glow_ink_sac"));
    spell(out, "snare", new Copy("Spider Web", "Cast Snare.", "minecraft:cobweb"));
    spell(out, "pebble", new Copy("Rock Throw", "Cast Pebble.", "minecraft:flint"));
    spell(out, "bubble", new Copy("Bubble", "Cast Air Bubble.", "minecraft:nautilus_shell"));
    spell(out, "lullaby", new Copy("Sing", "Cast Lullaby.", "minecraft:note_block"));
    spell(out, "enderpocket", new Copy("Stockpile", "Cast Ender Pocket.", "minecraft:ender_chest"));
    spell(out, "ember", new Copy("Ember", "Cast Ember.", "minecraft:fire_charge"));
    spell(out, "frostbolt", new Copy("Ice Shard", "Cast Frostbolt.", "minecraft:blue_ice"));
    spell(out, "swap", new Copy("Ally Switch", "Cast Swap.", "minecraft:ender_eye"));
    spell(out, "quake", new Copy("Magnitude", "Cast Quake.", "minecraft:mace"));
    spell(out, "pillar", new Copy("Stone Edge", "Cast Pillar.", "minecraft:pointed_dripstone"));
    spell(out, "charm", new Copy("Attract", "Cast Charm.", "minecraft:poppy"));
    spell(out, "fear", new Copy("Scary Face", "Cast Fear.", "minecraft:skeleton_skull"));
    spell(out, "rally", new Copy("Howl", "Cast Rally.", "minecraft:bell"));
    spell(out, "transfuse", new Copy("Heal Pulse", "Cast Transfusion.", "minecraft:red_dye"));
    spell(out, "harvest", new Copy("Harvest", "Cast Harvest.", "minecraft:golden_hoe"));
    spell(out, "dome", new Copy("Safeguard", "Cast Dome.", "minecraft:glass"));
    spell(out, "stairway", new Copy("Rock Climb", "Cast Stairway.", "minecraft:stone_stairs"));
    spell(out, "echo", new Copy("Echoed Voice", "Cast Echo.", "minecraft:calibrated_sculk_sensor"));
    spell(out, "levitate", new Copy("Telekinesis", "Cast Levitate.", "minecraft:feather"));
    // Spells batch 3
    spell(out, "thornskin", new Copy("Spiky Shield", "Cast Thornskin.", "minecraft:cactus"));
    spell(out, "frostwalk", new Copy("Icy Wind", "Cast Frostwalk.", "minecraft:packed_ice"));
    spell(out, "hex", new Copy("Hex", "Cast Hex.", "minecraft:wither_rose"));
    spell(out, "mist", new Copy("Mist", "Cast Mist.", "minecraft:light_gray_dye"));
    spell(out, "spores", new Copy("Spore", "Cast Spores.", "minecraft:brown_mushroom"));
    spell(out, "pixie", new Copy("Minimize", "Cast Pixie.", "minecraft:glow_berries"));
    spell(out, "skyhook", new Copy("Sky Drop", "Cast Skyhook.", "minecraft:fishing_rod"));
    spell(out, "wallcrawl", new Copy("Spider Web", "Cast Wallcrawl.", "minecraft:cobweb"));
    spell(out, "surge", new Copy("Surf", "Cast Surge.", "minecraft:trident"));
    spell(
        out, "staticfield", new Copy("Discharge", "Cast Static Field.", "minecraft:copper_ingot"));
    spell(out, "hailstorm", new Copy("Hail", "Cast Hailstorm.", "minecraft:snowball"));
    spell(out, "whirlpool", new Copy("Whirlpool", "Cast Whirlpool.", "minecraft:nautilus_shell"));
    spell(out, "cyclone", new Copy("Hurricane", "Cast Cyclone.", "minecraft:wind_charge"));
    spell(out, "thunderstep", new Copy("Volt Switch", "Cast Thunderstep.", "minecraft:echo_shard"));
    spell(out, "flamewreath", new Copy("Fire Spin", "Cast Flame Wreath.", "minecraft:fire_charge"));
    spell(out, "cauterize", new Copy("Burn Up", "Cast Cauterize.", "minecraft:flint_and_steel"));
    spell(out, "emberwalk", new Copy("Magma Storm", "Cast Emberwalk.", "minecraft:magma_cream"));
    spell(out, "gravitywell", new Copy("Gravity", "Cast Gravity Well.", "minecraft:heavy_core"));
    spell(out, "displace", new Copy("Ally Switch", "Cast Displace.", "minecraft:ender_pearl"));
    spell(out, "bulwark", new Copy("Wide Guard", "Cast Bulwark.", "minecraft:cobblestone_wall"));
    // Spells batch 4
    spell(out, "mirrorimage", new Copy("Substitute", "Cast Mirror Image.", "minecraft:glass_pane"));
    spell(out, "barkskin", new Copy("Ingrain", "Cast Barkskin.", "minecraft:oak_log"));
    spell(
        out,
        "lifebloom",
        new Copy("Floral Healing", "Cast Lifebloom.", "minecraft:flowering_azalea"));
    spell(out, "sentinel", new Copy("Lock-On", "Cast Sentinel.", "minecraft:amethyst_cluster"));
    spell(out, "swarm", new Copy("Attack Order", "Cast Swarm.", "minecraft:honeycomb"));
    spell(out, "banish", new Copy("Circle Throw", "Cast Banish.", "minecraft:ender_eye"));
    spell(out, "overcharge", new Copy("Charge", "Cast Overcharge.", "minecraft:lightning_rod"));
    spell(out, "repel", new Copy("Detect", "Cast Repel.", "minecraft:shield"));
    spell(out, "shatter", new Copy("Sheer Cold", "Cast Shatter.", "minecraft:ice"));
    spell(
        out,
        "astral",
        new Copy("Astral Barrage", "Cast Astral Projection.", "minecraft:phantom_membrane"));
    spell(out, "rift", new Copy("Hyperspace Hole", "Cast Rift.", "minecraft:end_portal_frame"));
    spell(out, "glacier", new Copy("Glaciate", "Cast Glacier.", "minecraft:blue_ice"));
    spell(out, "sanctuary", new Copy("Misty Terrain", "Cast Sanctuary.", "minecraft:beacon"));
    spell(
        out, "stormshield", new Copy("Shell Trap", "Cast Storm Shield.", "minecraft:copper_bulb"));
    spell(out, "whirlwind", new Copy("Rapid Spin", "Cast Whirlwind.", "minecraft:iron_sword"));
    spell(out, "vortex", new Copy("Twister", "Cast Vortex.", "minecraft:breeze_spawn_egg"));
    spell(out, "soullink", new Copy("Pain Split", "Cast Soul Link.", "minecraft:soul_lantern"));
    spell(out, "plague", new Copy("Toxic", "Cast Plague.", "minecraft:rotten_flesh"));
    spell(out, "earthguard", new Copy("Iron Defense", "Cast Earthguard.", "minecraft:iron_block"));
    spell(out, "skyfall", new Copy("Fly", "Cast Skyfall.", "minecraft:elytra"));
    // Spells batch 5
    spell(out, "tether", new Copy("Mean Look", "Cast Tether.", "minecraft:iron_chain"));
    spell(out, "stasis", new Copy("Imprison", "Cast Stasis.", "minecraft:clock"));
    spell(out, "phoenix", new Copy("Endure", "Cast Phoenix.", "minecraft:ghast_tear"));
    spell(out, "meteor", new Copy("Meteor Beam", "Cast Meteor.", "minecraft:magma_block"));
    spell(
        out,
        "seismic",
        new Copy("Earthquake", "Cast Seismic Wave.", "minecraft:cracked_stone_bricks"));
    spell(out, "tempest", new Copy("Wildbolt Storm", "Cast Tempest.", "minecraft:breeze_rod"));
    spell(
        out,
        "eyeofstorm",
        new Copy("Bleakwind Storm", "Cast Eye of the Storm.", "minecraft:heart_of_the_sea"));
    spell(
        out,
        "singularity",
        new Copy("Black Hole Eclipse", "Cast Singularity.", "minecraft:ender_eye"));
    spell(out, "starfall", new Copy("Draco Meteor", "Cast Starfall.", "minecraft:nether_star"));
    spell(out, "colossus", new Copy("Growth", "Cast Colossus.", "minecraft:anvil"));
    spell(out, "maelstrom", new Copy("Hydro Vortex", "Cast Maelstrom.", "minecraft:conduit"));
    spell(
        out, "timestop", new Copy("Roar of Time", "Cast Time Stop.", "minecraft:recovery_compass"));
    spell(out, "aegis", new Copy("King's Shield", "Cast Aegis.", "minecraft:shield"));
    spell(out, "inferno", new Copy("Inferno", "Cast Inferno.", "minecraft:blaze_rod"));
    spell(
        out, "avalanche", new Copy("Avalanche", "Cast Avalanche.", "minecraft:powder_snow_bucket"));
    spell(out, "yggdrasil", new Copy("Ingrain", "Cast Yggdrasil.", "minecraft:oak_sapling"));
    spell(out, "wyrmfire", new Copy("Dragon Breath", "Cast Wyrmfire.", "minecraft:dragon_breath"));
    spell(out, "exodus", new Copy("Fly", "Cast Exodus.", "minecraft:end_portal_frame"));
    spell(
        out,
        "deathmark",
        new Copy("Perish Song", "Cast Death Mark.", "minecraft:wither_skeleton_skull"));
    spell(out, "stormlord", new Copy("Bolt Strike", "Cast Stormlord.", "minecraft:mace"));
    // Spells batch 1
    spell(out, "spark", new Copy("Spark", "Cast Spark.", "minecraft:redstone"));
    spell(out, "featherfall", new Copy("Featherfall", "Cast Featherfall.", "minecraft:feather"));
    spell(out, "gills", new Copy("Gills", "Cast Gills.", "minecraft:dried_kelp"));
    spell(out, "owleyes", new Copy("Owl Eyes", "Cast Owl Eyes.", "minecraft:glow_berries"));
    spell(out, "kindle", new Copy("Kindle", "Cast Kindle.", "minecraft:coal"));
    spell(out, "mend", new Copy("Mend", "Cast Mend.", "minecraft:bone_meal"));
    spell(out, "gust", new Copy("Gust", "Cast Gust.", "minecraft:feather"));
    spell(
        out, "magnet", new Copy("Lodestone Pull", "Cast Lodestone Pull.", "minecraft:iron_nugget"));
    spell(out, "pathfinder", new Copy("Pathfinder", "Cast Pathfinder.", "minecraft:lapis_lazuli"));
    spell(out, "lastrites", new Copy("Last Rites", "Cast Last Rites.", "minecraft:bone"));
    spell(out, "sounding", new Copy("Sounding", "Cast Sounding.", "minecraft:stone"));
    spell(out, "barometer", new Copy("Barometer", "Cast Barometer.", "minecraft:copper_ingot"));
    spell(out, "tremor", new Copy("Tremorsense", "Cast Tremorsense.", "minecraft:flint"));
    spell(out, "chill", new Copy("Chill", "Cast Chill.", "minecraft:snowball"));
    spell(out, "stoneskin", new Copy("Stoneskin", "Cast Stoneskin.", "minecraft:stone"));
    spell(out, "scaffold", new Copy("Scaffold", "Cast Scaffold.", "minecraft:stick"));
    spell(out, "bridge", new Copy("Bridge", "Cast Bridge.", "minecraft:oak_planks"));
    spell(
        out,
        "workbench",
        new Copy("Pocket Workbench", "Cast Pocket Workbench.", "minecraft:crafting_table"));
    spell(out, "whistle", new Copy("Whistle", "Cast Whistle.", "minecraft:bone"));
    spell(out, "dash", new Copy("Dash", "Cast Dash.", "minecraft:feather"));

    root(
        out,
        "e_arena",
        new Copy("Mob Arena", "Waves you have survived.", "minecraft:iron_sword"),
        "minecraft:block/polished_blackstone");
    chain(
        out,
        "e_arena",
        "e_arena/wave",
        new Lines(
            new String[] {"1", "10", "25", "40", "60"},
            new String[] {
              "The power is on", "Quick Revive", "Juggernog", "Pack-a-Punch", "The Thundergun"
            },
            new String[] {
              "Clear a wave.",
              "Clear wave ten.",
              "Clear wave twenty-five.",
              "Clear wave forty.",
              "Clear wave sixty."
            },
            new String[] {
              "minecraft:iron_sword",
              "minecraft:diamond_sword",
              "minecraft:shield",
              "minecraft:netherite_sword",
              "minecraft:nether_star"
            }));
    child(
        out,
        "e_arena/clear",
        "e_arena",
        new Copy(
            "No more room in hell", "Clear an arena's final wave.", "minecraft:totem_of_undying"));

    root(
        out,
        "f_search",
        new Copy("Search and Destroy", "Red Warfare, over a career.", "minecraft:tnt"),
        "minecraft:block/red_concrete");
    chain(
        out,
        "f_search",
        "f_search/matches",
        new Lines(
            new String[] {"1", "25", "100"},
            new String[] {"Bravo Six, going dark", "Check your corners", "All ghillied up"},
            new String[] {
              "Play a Search and Destroy match.", "Play 25 matches.", "Play 100 matches."
            },
            new String[] {
              "minecraft:iron_sword", "minecraft:compass", "minecraft:netherite_chestplate"
            }));
    chain(
        out,
        "f_search/matches/1",
        "f_search/wins",
        new Lines(
            new String[] {"1", "10", "25", "50"},
            new String[] {"Target down", "UAV online", "Airstrike inbound", "Helicopter inbound"},
            new String[] {
              "Win a round.", "Win ten rounds.", "Win twenty-five rounds.", "Win fifty rounds."
            },
            new String[] {
              "minecraft:gold_ingot",
              "minecraft:emerald",
              "minecraft:diamond",
              "minecraft:nether_star"
            }));
    chain(
        out,
        "f_search",
        "f_search/kills",
        new Lines(
            new String[] {"1", "25", "100", "250"},
            new String[] {"First blood", "Tango down", "Headshot", "The numbers, Mason"},
            new String[] {
              "Get a kill.",
              "Get twenty-five kills.",
              "Get a hundred kills.",
              "Get two hundred fifty kills."
            },
            new String[] {
              "minecraft:arrow",
              "minecraft:iron_axe",
              "minecraft:diamond_sword",
              "minecraft:netherite_sword"
            }));
    chain(
        out,
        "f_search",
        "f_search/assists",
        new Lines(
            new String[] {"10", "50"},
            new String[] {"On your six", "Price has you"},
            new String[] {"Get ten assists.", "Get fifty assists."},
            new String[] {"minecraft:lead", "minecraft:name_tag"}));
    chain(
        out,
        "f_search",
        "f_search/winstreak",
        new Lines(
            new String[] {"3", "5"},
            new String[] {"Stay frosty", "Not one step back"},
            new String[] {"Win three rounds in a row.", "Win five rounds in a row."},
            new String[] {"minecraft:firework_rocket", "minecraft:firework_star"}));
    child(
        out,
        "f_search/killstreak",
        "f_search",
        new Copy("Care package inbound", "Earn a killstreak reward.", "minecraft:tnt"));
    child(
        out,
        "e_arena/wave/5",
        "e_arena",
        new Copy("First checkpoint", "Clear wave five.", "minecraft:shield"));
    child(
        out,
        "e_arena/wave/50",
        "e_arena",
        new Copy("Half a hundred", "Clear wave fifty.", "minecraft:diamond_sword"));
    child(
        out,
        "f_search/matches/10",
        "f_search",
        new Copy("Getting established", "Play ten matches.", "minecraft:compass"));
    child(
        out,
        "f_search/matches/50",
        "f_search",
        new Copy("Battle tested", "Play fifty matches.", "minecraft:iron_chestplate"));
    child(
        out,
        "f_search/assists/5",
        "f_search",
        new Copy("Team player", "Get five assists.", "minecraft:lead"));
    child(
        out,
        "f_search/assists/25",
        "f_search",
        new Copy("Covering fire", "Get twenty-five assists.", "minecraft:bow"));
    gameAdditions(out);
    return out;
  }

  private static void survivalAdditions(List<AdvancementDef> out) {
    for (var world : List.of("world", "frontier", "map2", "skylands")) {
      var name =
          switch (world) {
            case "world" -> "Spawn";
            case "map2" -> "Main Map 2";
            case "frontier" -> "Frontier";
            case "skylands" -> "Skylands";
            default -> throw new IllegalStateException(world);
          };
      child(
          out,
          "a_survival/worlds/" + world,
          "a_survival",
          new Copy("Visit " + name, "Visit " + name + ".", "minecraft:map"));
    }
    child(
        out,
        "a_survival/worlds/all",
        "a_survival",
        new Copy("Explorer", "Visit all four survival worlds.", "minecraft:filled_map"));
    child(
        out,
        "a_survival/creative_plot",
        "a_survival",
        new Copy("Room to create", "Claim a creative plot.", "minecraft:grass_block"));
    for (var count : new int[] {1, 3, 5}) {
      child(
          out,
          "a_survival/gates/" + count,
          "a_survival",
          new Copy(
              "Gate builder: " + count, "Build " + count + " Stargates.", "minecraft:obsidian"));
    }
    for (var count : new int[] {1, 10, 50}) {
      child(
          out,
          "a_survival/gate_trips/" + count,
          "a_survival",
          new Copy(
              "Stargate journeys: " + count,
              "Complete " + count + " Stargate journeys.",
              "minecraft:ender_eye"));
    }

    child(
        out,
        "a_survival/shop/open",
        "a_survival",
        new Copy("Open for business", "Create a player shop.", "minecraft:chest"));
    shopAdditions(out);
  }

  private static void shopAdditions(List<AdvancementDef> out) {
    for (var kind : List.of("customer", "merchant", "partners", "materials")) {
      var counts =
          switch (kind) {
            case "customer", "merchant" -> List.of(1, 10, 50);
            case "partners" -> List.of(5, 10);
            default -> List.of(5, 20);
          };
      for (var count : counts) {
        child(
            out,
            "a_survival/shop/" + kind + "/" + count,
            "a_survival",
            new Copy(
                "Market " + kind + " " + count,
                "Reach " + count + " in player shop " + kind + ".",
                "minecraft:emerald"));
      }
    }
    child(
        out,
        "a_survival/shop/barter",
        "a_survival",
        new Copy("Barterer", "Buy and sell at player shops.", "minecraft:gold_ingot"));
    child(
        out,
        "a_survival/shop/merchants/10",
        "a_survival",
        new Copy("Market Regular", "Trade with ten different merchants.", "minecraft:emerald"));
    child(
        out,
        "a_survival/community/camp",
        "a_survival",
        new Copy("Settler", "Found a camp.", "minecraft:campfire"));
    child(
        out,
        "a_survival/community/charter",
        "a_survival",
        new Copy("Founder", "Charter a camp into a town.", "minecraft:bell"));
    child(
        out,
        "a_survival/community/steward",
        "a_survival",
        new Copy("Steward", "Invite a player who joins your town.", "minecraft:lead"));
    mechanicAdditions(out);
  }

  private static void mechanicAdditions(List<AdvancementDef> out) {
    for (var action :
        List.of(
            "cooking_pot",
            "hidden_switch",
            "lift",
            "bridge",
            "door",
            "gate",
            "sign_copy",
            "painting",
            "moving",
            "decorator",
            "sort_container",
            "bank_deposit",
            "organizer")) {
      var name =
          switch (action) {
            case "cooking_pot" -> "Cook with a cooking pot.";
            case "hidden_switch" -> "Use a hidden switch.";
            case "lift" -> "Ride a lift.";
            case "bridge" -> "Operate a bridge.";
            case "door" -> "Operate a moving door.";
            case "gate" -> "Operate a moving gate.";
            case "sign_copy" -> "Copy a sign.";
            case "painting" -> "Change a painting.";
            case "moving" -> "Use a lift, bridge, moving door and gate.";
            case "decorator" -> "Copy a sign and change a painting.";
            case "sort_container" -> "Sort a container manually.";
            case "bank_deposit" -> "Deposit items from a bank to its shelves.";
            case "organizer" -> "Sort a container and deposit items to shelves.";
            default -> throw new IllegalStateException(action);
          };
      child(
          out,
          "a_survival/mechanics/" + action,
          "a_survival",
          new Copy("Mechanic: " + action.replace('_', ' '), name, "minecraft:redstone"));
    }
  }

  private static void gameAdditions(List<AdvancementDef> out) {
    for (var kind : List.of("arms", "defuses", "explosions")) {
      for (var count : List.of(1, 10, 50)) {
        child(
            out,
            "f_search/" + kind + "/" + count,
            "f_search",
            new Copy(
                "Objective " + kind + " " + count,
                "Earn " + count + " bomb " + kind + ".",
                "minecraft:tnt"));
      }
    }
    child(
        out,
        "f_search/maps",
        "f_search",
        new Copy("Cartographer", "Play five different maps.", "minecraft:map"));
    child(
        out,
        "f_search/kits",
        "f_search",
        new Copy("Tactician", "Win with three different kits.", "minecraft:chest"));
    child(
        out,
        "e_arena/classes",
        "e_arena",
        new Copy(
            "Versatile",
            "Clear wave thirty with three different classes.",
            "minecraft:armor_stand"));
    for (var boss :
        List.of(
            "parched_king",
            "gale_sovereign",
            "hexmaster",
            "heartwood",
            "warlord_gorrak",
            "ravager",
            "colossus",
            "warden")) {
      var name =
          switch (boss) {
            case "parched_king" -> "Parched King";
            case "gale_sovereign" -> "Gale Sovereign";
            case "hexmaster" -> "Hexmaster";
            case "heartwood" -> "Heartwood";
            case "warlord_gorrak" -> "Warlord Gorrak";
            case "ravager" -> "Ravager";
            case "colossus" -> "Colossus";
            case "warden" -> "Warden";
            default -> throw new IllegalStateException(boss);
          };
      child(
          out,
          "e_arena/boss/" + boss,
          "e_arena",
          new Copy(name, "Defeat " + name + " in the Colosseum.", "minecraft:netherite_sword"));
    }
    child(
        out,
        "a_survival/monsters/kills_10",
        "a_survival",
        new Copy(
            "Monster Hunter",
            "Defeat 10 levelled monsters in fair combat.",
            "minecraft:iron_sword"));
    child(
        out,
        "a_survival/monsters/kills_100",
        "a_survival/monsters/kills_10",
        new Copy(
            "Stormbane",
            "Defeat 100 levelled monsters in fair combat.",
            "minecraft:diamond_sword"));
    child(
        out,
        "a_survival/monsters/level_10",
        "a_survival",
        new Copy("A Worthy Foe", "Defeat a level 10 monster in fair combat.", "minecraft:shield"));
    child(
        out,
        "a_survival/monsters/level_25",
        "a_survival/monsters/level_10",
        new Copy(
            "Danger Rising", "Defeat a level 25 monster in fair combat.", "minecraft:diamond"));
    child(
        out,
        "a_survival/monsters/level_50",
        "a_survival/monsters/level_25",
        new Copy(
            "Eye of the Storm",
            "Defeat a level 50 monster in fair combat.",
            "minecraft:nether_star"));
  }

  private static void track(List<AdvancementDef> out, String id, String name, String icon) {
    var flavor = trackTitles(id);
    var suffixes = new String[5];
    var titles = new String[5];
    var descriptions = new String[5];
    var icons = new String[5];
    for (var level = 1; level <= 5; level++) {
      suffixes[level - 1] = Integer.toString(level);
      titles[level - 1] = flavor[level - 1];
      descriptions[level - 1] = "Reach " + name + " " + ROMAN[level - 1] + ".";
      icons[level - 1] = icon;
    }
    chain(out, "b_tracks", "b_tracks/" + id, new Lines(suffixes, titles, descriptions, icons));
  }

  private static String[] trackTitles(String id) {
    return switch (id) {
      case "shopkeeper" ->
          new String[] {
            "Dunder Mifflin",
            "Sell me this pen",
            "Take my money",
            "World's best boss",
            "I declare bankruptcy"
          };
      case "mechanic" ->
          new String[] {
            "A line of dust", "The repeater", "Sticky piston", "A BUD switch", "Observer block"
          };
      case "spellcaster" ->
          new String[] {
            "Trust no one",
            "The cipher wheel",
            "Not what he seems",
            "A deal with Bill",
            "Weirdmageddon"
          };
      case "governor" ->
          new String[] {
            "You're finally awake",
            "A stolen sweetroll",
            "Speak to the jarl",
            "Dragonsreach",
            "The Cloud District"
          };
      default -> throw new IllegalStateException("track titles: " + id);
    };
  }

  private static void skill(List<AdvancementDef> out, String id, String name, String icon) {
    var levels = new int[] {100, 250, 500, 1000};
    var flavor = skillTitles(id);
    var suffixes = new String[levels.length];
    var titles = new String[levels.length];
    var descriptions = new String[levels.length];
    var icons = new String[levels.length];
    for (var i = 0; i < levels.length; i++) {
      suffixes[i] = Integer.toString(levels[i]);
      titles[i] = flavor[i];
      descriptions[i] = "Reach " + name + " level " + levels[i] + ".";
      icons[i] = icon;
    }
    chain(out, "c_skills", "c_skills/" + id, new Lines(suffixes, titles, descriptions, icons));
  }

  private static String[] skillTitles(String id) {
    var titles = SKILL_TITLES.get(id);
    if (titles == null) {
      throw new IllegalStateException("skill titles: " + id);
    }
    return titles;
  }

  private static Map<String, String[]> skillTitlesMap() {
    return Map.ofEntries(
        Map.entry(
            "mining", new String[] {"Time to Mine!", "Branch mining", "DIAMONDS!", "Ice Caves"}),
        Map.entry(
            "woodcutting",
            new String[] {"Getting Wood", "Punching trees", "Dark oak", "Treecapitator"}),
        Map.entry(
            "excavation",
            new String[] {"Straight down", "This is fine", "A mineshaft", "Chaos Cubed"}),
        Map.entry(
            "herbalism",
            new String[] {
              "Blue mountain flower", "Wheat and a toe", "The White Phial", "Jarrin root"
            }),
        Map.entry("fishing", new String[] {"Old Rod", "Good Rod", "Super Rod", "Gyarados"}),
        Map.entry(
            "swords",
            new String[] {"Iron dagger", "The Skyforge", "Dawnbreaker", "Mehrunes' Razor"}),
        Map.entry("axes", new String[] {"A woodcutter's axe", "Orcish", "Wuuthrad", "Daedric"}),
        Map.entry(
            "archery",
            new String[] {"Arrow in the knee", "The sneak archer", "Bound bow", "Auriel's Bow"}),
        Map.entry(
            "unarmed",
            new String[] {
              "Gloves of the Pugilist", "Fists of Steel", "A Khajiit's claws", "Had enough?"
            }),
        Map.entry(
            "acrobatics",
            new String[] {"A two-block jump", "Water bucket", "MLG clutch", "The Dropper"}),
        Map.entry("repair", new String[] {"The anvil", "Prior work", "Too Expensive", "Mending"}),
        Map.entry(
            "taming", new String[] {"Good boy", "Sit, stay", "Leader of the Pack", "Shadowmere"}),
        Map.entry(
            "alchemy",
            new String[] {
              "Local Brewery", "Awkward potion", "A Furious Cocktail", "Philosopher's Stone"
            }),
        Map.entry(
            "smelting",
            new String[] {"Hot Topic", "Iron and coal", "Blast furnace", "Heart of the Forge"}),
        Map.entry(
            "salvage",
            new String[] {"Spare parts", "One man's trash", "Melt it down", "Nothing wasted"}),
        Map.entry("cooking", new String[] {"Porkchop", "Campfire stories", "The Lie", "Yes, Chef"}),
        Map.entry(
            "arcana",
            new String[] {
              "Lapis lazuli", "Bookshelf ring", "Level thirty", "The Arcane University"
            }),
        Map.entry(
            "exploration",
            new String[] {"Off the map", "Adventuring Time", "World's edge", "Far Lands"}),
        Map.entry(
            "seafaring",
            new String[] {"Oak boat", "Dolphin's Grace", "Riptide", "Heart of the Sea"}),
        Map.entry(
            "trading",
            new String[] {"Hrmm", "What a Deal!", "Hero of the Village", "Khajiit has wares"}));
  }

  private static void spell(List<AdvancementDef> out, String id, Copy copy) {
    child(out, "d_spells/" + id, "d_spells", copy);
  }

  private static void chain(
      List<AdvancementDef> out, String parent, String directory, Lines lines) {
    var previous = parent;
    for (var i = 0; i < lines.suffixes().length; i++) {
      var path = directory + "/" + lines.suffixes()[i];
      child(
          out,
          path,
          previous,
          new Copy(lines.titles()[i], lines.descriptions()[i], lines.icons()[i]));
      previous = path;
    }
  }

  private static void root(List<AdvancementDef> out, String path, Copy copy, String background) {
    out.add(
        new AdvancementDef(
            path, null, copy.title(), copy.description(), copy.icon(), background, true));
  }

  private static void child(List<AdvancementDef> out, String path, String parent, Copy copy) {
    out.add(
        new AdvancementDef(
            path, parent, copy.title(), copy.description(), copy.icon(), null, false));
  }

  // No fixed count: CatalogTest matches this list to the datapack files and to every spell, skill
  // and track, so adding a spell is one spell(...) line plus its generated file.
  private static List<AdvancementDef> validate(List<AdvancementDef> defs) {
    var paths = uniquePaths(defs);
    sameTabParents(defs, paths);
    return defs;
  }

  private static Set<String> uniquePaths(List<AdvancementDef> defs) {
    Set<String> paths = new LinkedHashSet<>();
    var roots = new ArrayList<String>();
    for (var def : defs) {
      if (!paths.add(def.path())) {
        throw new IllegalStateException("duplicate advancement " + def.path());
      }
      if (def.root()) {
        roots.add(def.path());
      }
    }
    if (!roots.equals(
        List.of("a_survival", "b_tracks", "c_skills", "d_spells", "e_arena", "f_search"))) {
      throw new IllegalStateException("tab roots: " + roots);
    }
    return paths;
  }

  private static void sameTabParents(List<AdvancementDef> defs, Set<String> paths) {
    for (var def : defs) {
      if (def.root()) {
        continue;
      }
      var parent = def.parent();
      if (parent == null || !paths.contains(parent)) {
        throw new IllegalStateException(def.path() + " parents a missing advancement");
      }
      var parentTab = parent.contains("/") ? parent.substring(0, parent.indexOf('/')) : parent;
      if (!def.tab().equals(parentTab)) {
        throw new IllegalStateException(def.path() + " parents another tab");
      }
    }
  }

  /** Parallel text for one chain. The arrays are the same length, in chain order. */
  private static final class Lines {
    private final String[] suffixes;
    private final String[] titles;
    private final String[] descriptions;
    private final String[] icons;

    private Lines(String[] suffixes, String[] titles, String[] descriptions, String[] icons) {
      this.suffixes = suffixes;
      this.titles = titles;
      this.descriptions = descriptions;
      this.icons = icons;
    }

    private String[] suffixes() {
      return suffixes;
    }

    private String[] titles() {
      return titles;
    }

    private String[] descriptions() {
      return descriptions;
    }

    private String[] icons() {
      return icons;
    }
  }

  /** The literal title, description, and vanilla item icon of one advancement. */
  private record Copy(String title, String description, String icon) {}
}
