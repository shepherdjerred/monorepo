// Ported from libraryaddict's Red Warfare
// (redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/kits/*.java and
// redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/SearchAndDestroy.java, the
// kit order); see packages/the-storm/NOTICE. Sapper, Saboteur, Spotter, Grappler, Bannerman,
// Engineer, Tracker and Decoy are new to The Storm.
package com.shepherdjerred.thestorm.rwf.domain.kit;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import com.shepherdjerred.thestorm.rwf.domain.bomb.FuseBonus;
import com.shepherdjerred.thestorm.rwf.domain.bomb.FuseType;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * Every kit a match offers: Red Warfare's twenty-five and The Storm's eight, in the kit menu's
 * order. Red Warfare's own menu listed its kits in {@code SearchAndDestroy}'s order (Trooper,
 * Berserker, Demolitions, ... Bleeder); Equality, Inertia and Sacrificial, which it never offered
 * in play, follow, and the new kits close the list. The module's KITS.md describes every one.
 *
 * <p>Six of Red Warfare's kits stay free for good: Trooper, Longbow, Shortbow, Rewind, Medic and
 * Teleporter. Every other kit is bought with Red Warfare credits at its original price. A kit's
 * {@link KitTier} follows its price: up to 200 credits is basic, up to 350 mid, and more advanced.
 */
public final class KitBook {

  private static final String RED = "#FF0000";
  private static final String AQUA = "#00FFFF";
  private static final String WHITE = "#FFFFFF";
  private static final String BLACK = "#000000";
  private static final String DARK = "#2B2B2B";

  public static final KitSpec TROOPER =
      kit(
          new Card(
              "trooper",
              RwfCopy.kitTrooperName(),
              // Red Warfare's words: five golden apples, though it gave three.
              RwfCopy.kitTrooperDescription(),
              0,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD").enchanted("sharpness", 1),
                  ItemSpec.of("GOLDEN_APPLE", 3)),
              fullSet("IRON"),
              Optional.empty()),
          new KitSpec.Menu("IRON_SWORD", RwfCopy.kitTrooperSummary()));

  public static final KitSpec BERSERKER =
      kit(
          new Card(
              "berserker",
              RwfCopy.kitBerserkerName(),
              RwfCopy.kitBerserkerDescription(),
              400,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_AXE").enchanted("sharpness", 2), ItemSpec.of("COOKED_BEEF", 2)),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET)),
              Optional.of("berserker")),
          new KitSpec.Menu("DIAMOND_AXE", RwfCopy.kitBerserkerSummary()));

  public static final KitSpec DEMOLITIONS =
      kit(
          new Card(
              "demolitions",
              RwfCopy.kitDemolitionsName(),
              RwfCopy.kitDemolitionsDescription(),
              300,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              Optional.of(new FuseBonus(FuseType.BOMB_SPEED, 5)),
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(RwfCopy.kitDemolitionsItemSword(), "red")
                      .enchanted("fire_aspect", 2),
                  ItemSpec.of("STONE_PRESSURE_PLATE", 2)
                      .named(RwfCopy.kitDemolitionsItemLandmine(), "yellow")),
              List.of(
                  ItemSpec.armor("GOLDEN_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("demolitions")),
          new KitSpec.Menu("STONE_PRESSURE_PLATE", RwfCopy.kitDemolitionsSummary()));

  public static final KitSpec DWARF =
      kit(
          new Card(
              "dwarf",
              RwfCopy.kitDwarfName(),
              RwfCopy.kitDwarfDescription(),
              500,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(List.of(ItemSpec.of("IRON_SWORD")), fullSet("IRON"), Optional.of("dwarf")),
          new KitSpec.Menu("EXPERIENCE_BOTTLE", RwfCopy.kitDwarfSummary()));

  public static final KitSpec EXPLOSIVE =
      kit(
          new Card(
              "explosive",
              RwfCopy.kitExplosiveName(),
              RwfCopy.kitExplosiveDescription(),
              150,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD").enchanted("knockback", 1),
                  ItemSpec.of("EGG", 5).named(RwfCopy.kitExplosiveItemRpg(), "yellow"),
                  ItemSpec.of("FIREWORK_STAR", 10)
                      .named(RwfCopy.kitExplosiveItemGrenade(), "yellow")
                      .dyed(ItemLook.TEAM_DYE)),
              List.of(
                  ItemSpec.armor("DIAMOND_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("GOLDEN_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("GOLDEN_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("DIAMOND_HELMET", ArmorSlot.HELMET)),
              Optional.of("explosive")),
          new KitSpec.Menu("FIREWORK_STAR", "#FF0000", RwfCopy.kitExplosiveSummary()));

  public static final KitSpec GHOST =
      kit(
          new Card(
              "ghost",
              RwfCopy.kitGhostName(),
              RwfCopy.kitGhostDescription(),
              150,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("GOLDEN_SWORD").enchanted("sharpness", 2),
                  ItemSpec.gap(),
                  ItemSpec.of("ENDER_PEARL", 4)),
              List.of(),
              Optional.of("ghost")),
          new KitSpec.Menu("GHAST_TEAR", RwfCopy.kitGhostSummary()));

  public static final KitSpec JUGGERNAUT =
      kit(
          new Card(
              "juggernaut",
              RwfCopy.kitJuggernautName(),
              RwfCopy.kitJuggernautDescription(),
              350,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("STONE_SWORD")),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("DIAMOND_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET)),
              Optional.of("juggernaut")),
          new KitSpec.Menu("DIAMOND_CHESTPLATE", RwfCopy.kitJuggernautSummary()));

  public static final KitSpec LONGBOW =
      kit(
          new Card(
              "longbow",
              RwfCopy.kitLongbowName(),
              RwfCopy.kitLongbowDescription(),
              0,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("BOW").enchanted("infinity", 1).enchanted("punch", 3),
                  ItemSpec.of("ARROW")),
              archerArmor(),
              Optional.empty()),
          new KitSpec.Menu("BOW", RwfCopy.kitLongbowSummary()));

  public static final KitSpec MEDIC =
      kit(
          new Card(
              "medic",
              RwfCopy.kitMedicName(),
              RwfCopy.kitMedicDescription(),
              0,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("BLAZE_ROD").named("", "gold"),
                  ItemSpec.of("GOLDEN_APPLE", 20)),
              fullSet("GOLDEN"),
              Optional.of("medic")),
          new KitSpec.Menu("GOLDEN_APPLE", RwfCopy.kitMedicSummary()));

  public static final KitSpec PYRO =
      kit(
          new Card(
              "pyro",
              RwfCopy.kitPyroName(),
              RwfCopy.kitPyroDescription(),
              200,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .enchanted("fire_aspect", 2)
                      .named(RwfCopy.kitPyroItemSword(), "red"),
                  ItemSpec.of("BOW")
                      .enchanted("flame", 2)
                      .enchanted("infinity", 1)
                      .named(RwfCopy.kitPyroItemBow(), "red"),
                  ItemSpec.of("ARROW")),
              List.of(
                  fireproof(ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS)),
                  fireproof(ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS).dyed(RED)),
                  fireproof(ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE).dyed(RED)),
                  fireproof(ItemSpec.armor("LEATHER_HELMET", ArmorSlot.HELMET).dyed(RED))),
              Optional.empty()),
          new KitSpec.Menu("FLINT_AND_STEEL", RwfCopy.kitPyroSummary()));

  public static final KitSpec REWIND =
      kit(
          new Card(
              "rewind",
              RwfCopy.kitRewindName(),
              RwfCopy.kitRewindDescription(),
              0,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("CLOCK").named(RwfCopy.kitRewindItemClock(), "gold")),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE)
                      .enchanted("protection", 1),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("rewind")),
          new KitSpec.Menu("CLOCK", RwfCopy.kitRewindSummary()));

  public static final KitSpec SHORTBOW =
      kit(
          new Card(
              "shortbow",
              RwfCopy.kitShortbowName(),
              RwfCopy.kitShortbowDescription(),
              0,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("WOODEN_SWORD").enchanted("knockback", 1),
                  ItemSpec.of("BOW").enchanted("infinity", 1).enchanted("power", 2),
                  ItemSpec.of("ARROW")),
              archerArmor(),
              Optional.empty()),
          new KitSpec.Menu("BOW", RwfCopy.kitShortbowSummary()));

  public static final KitSpec SPY =
      kit(
          new Card(
              "spy",
              RwfCopy.kitSpyName(),
              RwfCopy.kitSpyDescription(),
              250,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(List.of(ItemSpec.of("IRON_SWORD")), fullSet("IRON"), Optional.of("spy")),
          new KitSpec.Menu("SKELETON_SKULL", RwfCopy.kitSpySummary()));

  public static final KitSpec TELEPORTER =
      kit(
          new Card(
              "teleporter",
              RwfCopy.kitTeleporterName(),
              RwfCopy.kitTeleporterDescription(),
              0,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("QUARTZ")
                      .named(RwfCopy.kitTeleporterItemCreator(), "blue")
                      .lore("green", RwfCopy.kitTeleporterItemCreatorLore()),
                  ItemSpec.of("MAP")
                      .named(RwfCopy.kitTeleporterItemRemote(), "blue")
                      .lore(
                          "green",
                          RwfCopy.kitTeleporterItemRemoteLoreOne(),
                          RwfCopy.kitTeleporterItemRemoteLoreTwo())),
              fullSet("IRON"),
              Optional.of("teleporter")),
          new KitSpec.Menu("SPAWNER", RwfCopy.kitTeleporterSummary()));

  public static final KitSpec VAMPIRE =
      kit(
          new Card(
              "vampire",
              RwfCopy.kitVampireName(),
              RwfCopy.kitVampireDescription(),
              300,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(RwfCopy.kitVampireItemSword(), "red")
                      .enchanted("sharpness", 1)),
              fullSet("IRON"),
              Optional.of("vampire")),
          new KitSpec.Menu("RED_DYE", RwfCopy.kitVampireSummary()));

  public static final KitSpec VENOM =
      kit(
          new Card(
              "venom",
              RwfCopy.kitVenomName(),
              RwfCopy.kitVenomDescription(),
              400,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(RwfCopy.kitVenomItemSword(), "dark_green")
                      .glinting()
                      .lore("gray", "", RwfCopy.kitVenomItemSwordLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("GOLDEN_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("venom")),
          new KitSpec.Menu("POTION", "#4E9331", RwfCopy.kitVenomSummary()));

  public static final KitSpec WARPER =
      kit(
          new Card(
              "warper",
              RwfCopy.kitWarperName(),
              RwfCopy.kitWarperDescription(),
              250,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD").enchanted("sharpness", 1),
                  ItemSpec.of("BLAZE_ROD").named(RwfCopy.kitWarperItemWand(), "gold")),
              fullSet("IRON"),
              Optional.of("warper")),
          new KitSpec.Menu("BLAZE_ROD", RwfCopy.kitWarperSummary()));

  public static final KitSpec NINJA =
      kit(
          new Card(
              "ninja",
              RwfCopy.kitNinjaName(),
              RwfCopy.kitNinjaDescription(),
              200,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("ENDER_PEARL", 6)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS)
                      .enchanted("feather_falling", 2),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET)),
              Optional.of("ninja")),
          new KitSpec.Menu("ENDER_PEARL", RwfCopy.kitNinjaSummary()));

  public static final KitSpec FROST =
      kit(
          new Card(
              "frost",
              RwfCopy.kitFrostName(),
              RwfCopy.kitFrostDescription(),
              150,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).dyed(AQUA),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS).dyed(AQUA),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE).dyed(AQUA),
                  ItemSpec.armor("LEATHER_HELMET", ArmorSlot.HELMET).dyed(AQUA)),
              Optional.of("frost")),
          new KitSpec.Menu("ICE", RwfCopy.kitFrostSummary()));

  public static final KitSpec SKINNER =
      kit(
          new Card(
              "skinner",
              RwfCopy.kitSkinnerName(),
              RwfCopy.kitSkinnerDescription(),
              300,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("IRON_SWORD").enchanted("silk_touch", 1)),
              fullSet("IRON"),
              Optional.of("skinner")),
          new KitSpec.Menu("LEATHER_CHESTPLATE", "#FFDAB9", RwfCopy.kitSkinnerSummary()));

  public static final KitSpec WRAITH =
      kit(
          new Card(
              "wraith",
              RwfCopy.kitWraithName(),
              RwfCopy.kitWraithDescription(),
              200,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("BOW").enchanted("infinity", 1).enchanted("power", 2),
                  ItemSpec.of("ARROW")),
              List.of(),
              Optional.of("wraith")),
          new KitSpec.Menu("TIPPED_ARROW", RwfCopy.kitWraithSummary()));

  public static final KitSpec BLEEDER =
      kit(
          new Card(
              "bleeder",
              RwfCopy.kitBleederName(),
              RwfCopy.kitBleederDescription(),
              400,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("WOODEN_SWORD").named(RwfCopy.kitBleederItemSword(), "dark_red")),
              fullSet("CHAINMAIL"),
              Optional.of("bleeder")),
          new KitSpec.Menu("WOODEN_SWORD", RwfCopy.kitBleederSummary()));

  public static final KitSpec EQUALITY =
      kit(
          new Card(
              "equality",
              RwfCopy.kitEqualityName(),
              RwfCopy.kitEqualityDescription(),
              350,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).dyed(WHITE),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS).dyed(BLACK),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE).dyed(WHITE),
                  ItemSpec.armor("LEATHER_HELMET", ArmorSlot.HELMET).dyed(BLACK)),
              Optional.of("equality")),
          new KitSpec.Menu("SMOOTH_STONE_SLAB", RwfCopy.kitEqualitySummary()));

  public static final KitSpec INERTIA =
      kit(
          new Card(
              "inertia",
              RwfCopy.kitInertiaName(),
              RwfCopy.kitInertiaDescription(),
              350,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("WOODEN_SWORD"), ItemSpec.of("SHIELD")),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS).enchanted("protection", 2),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS).enchanted("protection", 2),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE)
                      .enchanted("protection", 2),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET).enchanted("protection", 2)),
              Optional.of("inertia")),
          new KitSpec.Menu("QUARTZ", RwfCopy.kitInertiaSummary()));

  public static final KitSpec SACRIFICIAL =
      kit(
          new Card(
              "sacrificial",
              RwfCopy.kitSacrificialName(),
              RwfCopy.kitSacrificialDescription(),
              500,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("WOODEN_SWORD").enchanted("knockback", 1),
                  ItemSpec.of("RED_DYE").named(RwfCopy.kitSacrificialItemMagic(), "red"),
                  ItemSpec.of("COOKED_BEEF", 10),
                  // Two shears in one slot, as Red Warfare overstacked them: each snips once.
                  ItemSpec.of("SHEARS", 2).named(RwfCopy.kitSacrificialItemShears(), "red")),
              fullSet("IRON"),
              Optional.of("sacrificial")),
          new KitSpec.Menu("COOKED_BEEF", RwfCopy.kitSacrificialSummary()));

  public static final KitSpec SAPPER =
      kit(
          new Card(
              "sapper",
              RwfCopy.kitSapperName(),
              RwfCopy.kitSapperDescription(),
              150,
              KitTier.BASIC,
              KitCategory.TACTICAL),
          gear(
              Optional.of(new FuseBonus(FuseType.BOMB_DEFUSING, 3)),
              List.of(ItemSpec.of("IRON_SWORD")),
              fullSet("CHAINMAIL"),
              Optional.of("sapper")),
          new KitSpec.Menu("SHEARS", RwfCopy.kitSapperSummary()));

  public static final KitSpec SABOTEUR =
      kit(
          new Card(
              "saboteur",
              RwfCopy.kitSaboteurName(),
              RwfCopy.kitSaboteurDescription(),
              200,
              KitTier.BASIC,
              KitCategory.TACTICAL),
          gear(
              Optional.of(new FuseBonus(FuseType.BOMB_ARMING, 3)),
              List.of(ItemSpec.of("STONE_SWORD")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).dyed(DARK),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS).dyed(DARK),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE).dyed(DARK),
                  ItemSpec.armor("LEATHER_HELMET", ArmorSlot.HELMET).dyed(DARK)),
              Optional.of("saboteur")),
          new KitSpec.Menu("REDSTONE_TORCH", RwfCopy.kitSaboteurSummary()));

  public static final KitSpec SPOTTER =
      kit(
          new Card(
              "spotter",
              RwfCopy.kitSpotterName(),
              RwfCopy.kitSpotterDescription(),
              250,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("SPYGLASS")
                      .named(RwfCopy.kitSpotterItemGlass(), "aqua")
                      .lore("green", RwfCopy.kitSpotterItemGlassLore())),
              archerArmor(),
              Optional.of("spotter")),
          new KitSpec.Menu("SPYGLASS", RwfCopy.kitSpotterSummary()));

  public static final KitSpec GRAPPLER =
      kit(
          new Card(
              "grappler",
              RwfCopy.kitGrapplerName(),
              RwfCopy.kitGrapplerDescription(),
              300,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("FISHING_ROD")
                      .named(RwfCopy.kitGrapplerItemHook(), "gold")
                      .lore("green", RwfCopy.kitGrapplerItemHookLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("grappler")),
          new KitSpec.Menu("FISHING_ROD", RwfCopy.kitGrapplerSummary()));

  public static final KitSpec BANNERMAN =
      kit(
          new Card(
              "bannerman",
              RwfCopy.kitBannermanName(),
              RwfCopy.kitBannermanDescription(),
              300,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("WHITE_BANNER")
                      .named(RwfCopy.kitBannermanItemBanner(), "gold")
                      .dyed(ItemLook.TEAM_DYE)
                      .lore("green", RwfCopy.kitBannermanItemBannerLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET)),
              Optional.of("bannerman")),
          new KitSpec.Menu("WHITE_BANNER", RwfCopy.kitBannermanSummary()));

  public static final KitSpec ENGINEER =
      kit(
          new Card(
              "engineer",
              RwfCopy.kitEngineerName(),
              RwfCopy.kitEngineerDescription(),
              400,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("BRICKS")
                      .named(RwfCopy.kitEngineerItemBarricade(), "gold")
                      .lore("green", RwfCopy.kitEngineerItemBarricadeLore())),
              fullSet("IRON"),
              Optional.of("engineer")),
          new KitSpec.Menu("BRICKS", RwfCopy.kitEngineerSummary()));

  public static final KitSpec TRACKER =
      kit(
          new Card(
              "tracker",
              RwfCopy.kitTrackerName(),
              RwfCopy.kitTrackerDescription(),
              400,
              KitTier.ADVANCED,
              KitCategory.RANGED),
          gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("CROSSBOW"), ItemSpec.of("ARROW", 32)),
              archerArmor(),
              Optional.of("tracker")),
          new KitSpec.Menu("CROSSBOW", RwfCopy.kitTrackerSummary()));

  public static final KitSpec DECOY =
      kit(
          new Card(
              "decoy",
              RwfCopy.kitDecoyName(),
              RwfCopy.kitDecoyDescription(),
              450,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("ARMOR_STAND")
                      .named(RwfCopy.kitDecoyItemDecoy(), "gold")
                      .lore("green", RwfCopy.kitDecoyItemDecoyLore())),
              fullSet("IRON"),
              Optional.of("decoy")),
          new KitSpec.Menu("ARMOR_STAND", RwfCopy.kitDecoySummary()));

  /** Every kit, in the kit menu's order. */
  public static final List<KitSpec> ALL =
      List.of(
          TROOPER,
          BERSERKER,
          DEMOLITIONS,
          DWARF,
          EXPLOSIVE,
          GHOST,
          JUGGERNAUT,
          LONGBOW,
          MEDIC,
          PYRO,
          REWIND,
          SHORTBOW,
          SPY,
          TELEPORTER,
          VAMPIRE,
          VENOM,
          WARPER,
          NINJA,
          FROST,
          SKINNER,
          WRAITH,
          BLEEDER,
          EQUALITY,
          INERTIA,
          SACRIFICIAL,
          SAPPER,
          SABOTEUR,
          SPOTTER,
          GRAPPLER,
          BANNERMAN,
          ENGINEER,
          TRACKER,
          DECOY,
          ExpansionKits.DUELIST,
          ExpansionKits.KNIGHT,
          ExpansionKits.RAVAGER,
          ExpansionKits.ACROBAT,
          ExpansionKits.ALCHEMIST,
          ExpansionKits.SCAVENGER,
          ExpansionKits.ARBALIST,
          ExpansionKits.VOLLEY,
          ExpansionKits.MARKSMAN,
          ExpansionKits.WINDRUNNER,
          ExpansionKits.HARPOONER,
          ExpansionKits.FLETCHER,
          ExpansionKits.LANCER,
          ExpansionKits.MACEGUARD,
          ExpansionKits.QUARTERMASTER,
          ExpansionKits.WARDEN,
          ExpansionKits.SMOKESCREEN,
          ExpansionKits.TACTICIAN);

  /**
   * The four kits The Storm first shipped, offered on their own while the expanded kit list is
   * switched off, and the kits the generated lobby has alcoves for.
   */
  public static final List<KitSpec> MILESTONE_ONE = List.of(TROOPER, LONGBOW, SHORTBOW, REWIND);

  /**
   * Kits the teams share out evenly before anyone else is placed, as Red Warfare's {@code
   * isBalancedTeams} kits were.
   */
  public static final Set<String> SPREAD_EVENLY = Set.of(MEDIC.id());

  /**
   * Kits an enemy spectator may not teleport to, as Red Warfare's {@code canTeleportTo} kept the
   * stealth kits hidden.
   */
  public static final Set<String> HIDDEN_FROM_SPECTATORS = Set.of(GHOST.id(), WRAITH.id());

  /** The kit a member fights with when they never picked one. */
  public static final KitSpec DEFAULT = TROOPER;

  private KitBook() {}

  public static Optional<KitSpec> byId(String id) {
    return ALL.stream().filter(kit -> kit.id().equals(id)).findFirst();
  }

  /**
   * A kit's identity and price.
   *
   * @param id the kit id
   * @param name its display name
   * @param description Red Warfare's description
   * @param price its price in credits
   * @param tier its tier
   */
  private record Card(
      String id, String name, String description, int price, KitTier tier, KitCategory category) {}

  /**
   * What a kit carries.
   *
   * @param fuse its fuse bonus, if any
   * @param hotbar its hotbar
   * @param armor its armour
   * @param ability its ability id, if any
   */
  private record Gear(
      Optional<FuseBonus> fuse,
      List<ItemSpec> hotbar,
      List<ItemSpec> armor,
      Optional<String> ability) {}

  private static Gear gear(List<ItemSpec> hotbar, List<ItemSpec> armor, Optional<String> ability) {
    return new Gear(Optional.empty(), hotbar, armor, ability);
  }

  private static Gear gear(
      Optional<FuseBonus> fuse,
      List<ItemSpec> hotbar,
      List<ItemSpec> armor,
      Optional<String> ability) {
    return new Gear(fuse, hotbar, armor, ability);
  }

  private static KitSpec kit(Card card, Gear gear, KitSpec.Menu menu) {
    return new KitSpec(
        card.id(),
        card.name(),
        card.description(),
        card.price(),
        card.tier(),
        card.category(),
        card.price() == 0 ? KitAvailability.FREE : KitAvailability.PURCHASE,
        gear.fuse(),
        gear.hotbar(),
        gear.armor(),
        gear.ability(),
        menu);
  }

  private static List<ItemSpec> fullSet(String tier) {
    return List.of(
        ItemSpec.armor(tier + "_BOOTS", ArmorSlot.BOOTS),
        ItemSpec.armor(tier + "_LEGGINGS", ArmorSlot.LEGGINGS),
        ItemSpec.armor(tier + "_CHESTPLATE", ArmorSlot.CHESTPLATE),
        ItemSpec.armor(tier + "_HELMET", ArmorSlot.HELMET));
  }

  /** Chain boots and helmet with iron leggings and chestplate, as both archers wore. */
  private static List<ItemSpec> archerArmor() {
    return List.of(
        ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
        ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
        ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
        ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET));
  }

  /** Pyro's armour enchantments: Fire Protection I, Blast Protection II, Projectile I. */
  private static ItemSpec fireproof(ItemSpec piece) {
    return piece
        .enchanted("fire_protection", 1)
        .enchanted("blast_protection", 2)
        .enchanted("projectile_protection", 1);
  }
}
