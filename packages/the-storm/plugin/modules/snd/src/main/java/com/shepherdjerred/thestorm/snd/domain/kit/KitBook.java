// Ported from libraryaddict's Red Warfare
// (redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/kits/*.java and
// redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/SearchAndDestroy.java, the
// kit order); see packages/the-storm/NOTICE. Sapper, Saboteur, Spotter, Grappler, Bannerman,
// Engineer, Tracker and Decoy are new to The Storm.
package com.shepherdjerred.thestorm.snd.domain.kit;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.bomb.FuseBonus;
import com.shepherdjerred.thestorm.snd.domain.bomb.FuseType;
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
 * Teleporter. Every other kit is bought with Red Warfare credits, at three fifths of its original
 * price rounded to ten. A bought kit's {@link KitTier} follows its price ({@link
 * KitTier#forPrice}): up to 120 credits is basic, up to 210 mid, and more advanced.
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
              SndCopy.kitTrooperName(),
              // Red Warfare's words: five golden apples, though it gave three.
              SndCopy.kitTrooperDescription(),
              0,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD").enchanted("sharpness", 1),
                  ItemSpec.of("GOLDEN_APPLE", 3)),
              fullSet("IRON"),
              Optional.empty()),
          new KitSpec.Menu("IRON_SWORD", SndCopy.kitTrooperSummary()));

  public static final KitSpec BERSERKER =
      kit(
          new Card(
              "berserker",
              SndCopy.kitBerserkerName(),
              SndCopy.kitBerserkerDescription(),
              240,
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
          new KitSpec.Menu("DIAMOND_AXE", SndCopy.kitBerserkerSummary()));

  public static final KitSpec DEMOLITIONS =
      kit(
          new Card(
              "demolitions",
              SndCopy.kitDemolitionsName(),
              SndCopy.kitDemolitionsDescription(),
              180,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              Optional.of(new FuseBonus(FuseType.BOMB_SPEED, 5)),
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(SndCopy.kitDemolitionsItemSword(), "red")
                      .enchanted("fire_aspect", 2),
                  ItemSpec.of("STONE_PRESSURE_PLATE", 2)
                      .named(SndCopy.kitDemolitionsItemLandmine(), "yellow")),
              List.of(
                  ItemSpec.armor("GOLDEN_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("demolitions")),
          new KitSpec.Menu("STONE_PRESSURE_PLATE", SndCopy.kitDemolitionsSummary()));

  public static final KitSpec DWARF =
      kit(
          new Card(
              "dwarf",
              SndCopy.kitDwarfName(),
              SndCopy.kitDwarfDescription(),
              300,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(List.of(ItemSpec.of("IRON_SWORD")), fullSet("IRON"), Optional.of("dwarf")),
          new KitSpec.Menu("EXPERIENCE_BOTTLE", SndCopy.kitDwarfSummary()));

  public static final KitSpec EXPLOSIVE =
      kit(
          new Card(
              "explosive",
              SndCopy.kitExplosiveName(),
              SndCopy.kitExplosiveDescription(),
              90,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD").enchanted("knockback", 1),
                  ItemSpec.of("EGG", 5).named(SndCopy.kitExplosiveItemRpg(), "yellow"),
                  ItemSpec.of("FIREWORK_STAR", 10)
                      .named(SndCopy.kitExplosiveItemGrenade(), "yellow")
                      .dyed(ItemLook.TEAM_DYE)),
              List.of(
                  ItemSpec.armor("DIAMOND_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("GOLDEN_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("GOLDEN_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("DIAMOND_HELMET", ArmorSlot.HELMET)),
              Optional.of("explosive")),
          new KitSpec.Menu("FIREWORK_STAR", "#FF0000", SndCopy.kitExplosiveSummary()));

  public static final KitSpec GHOST =
      kit(
          new Card(
              "ghost",
              SndCopy.kitGhostName(),
              SndCopy.kitGhostDescription(),
              90,
              KitTier.BASIC,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("GOLDEN_SWORD").enchanted("sharpness", 2),
                  ItemSpec.gap(),
                  ItemSpec.of("ENDER_PEARL", 4)),
              List.of(),
              Optional.of("ghost")),
          new KitSpec.Menu("GHAST_TEAR", SndCopy.kitGhostSummary()));

  public static final KitSpec JUGGERNAUT =
      kit(
          new Card(
              "juggernaut",
              SndCopy.kitJuggernautName(),
              SndCopy.kitJuggernautDescription(),
              210,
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
          new KitSpec.Menu("DIAMOND_CHESTPLATE", SndCopy.kitJuggernautSummary()));

  public static final KitSpec LONGBOW =
      kit(
          new Card(
              "longbow",
              SndCopy.kitLongbowName(),
              SndCopy.kitLongbowDescription(),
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
          new KitSpec.Menu("BOW", SndCopy.kitLongbowSummary()));

  public static final KitSpec MEDIC =
      kit(
          new Card(
              "medic",
              SndCopy.kitMedicName(),
              SndCopy.kitMedicDescription(),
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
          new KitSpec.Menu("GOLDEN_APPLE", SndCopy.kitMedicSummary()));

  public static final KitSpec PYRO =
      kit(
          new Card(
              "pyro",
              SndCopy.kitPyroName(),
              SndCopy.kitPyroDescription(),
              120,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .enchanted("fire_aspect", 2)
                      .named(SndCopy.kitPyroItemSword(), "red"),
                  ItemSpec.of("BOW")
                      .enchanted("flame", 2)
                      .enchanted("infinity", 1)
                      .named(SndCopy.kitPyroItemBow(), "red"),
                  ItemSpec.of("ARROW")),
              List.of(
                  fireproof(ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS)),
                  fireproof(ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS).dyed(RED)),
                  fireproof(ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE).dyed(RED)),
                  fireproof(ItemSpec.armor("LEATHER_HELMET", ArmorSlot.HELMET).dyed(RED))),
              Optional.empty()),
          new KitSpec.Menu("FLINT_AND_STEEL", SndCopy.kitPyroSummary()));

  public static final KitSpec REWIND =
      kit(
          new Card(
              "rewind",
              SndCopy.kitRewindName(),
              SndCopy.kitRewindDescription(),
              0,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("CLOCK").named(SndCopy.kitRewindItemClock(), "gold")),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE)
                      .enchanted("protection", 1),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("rewind")),
          new KitSpec.Menu("CLOCK", SndCopy.kitRewindSummary()));

  public static final KitSpec SHORTBOW =
      kit(
          new Card(
              "shortbow",
              SndCopy.kitShortbowName(),
              SndCopy.kitShortbowDescription(),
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
          new KitSpec.Menu("BOW", SndCopy.kitShortbowSummary()));

  public static final KitSpec SPY =
      kit(
          new Card(
              "spy",
              SndCopy.kitSpyName(),
              SndCopy.kitSpyDescription(),
              150,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(List.of(ItemSpec.of("IRON_SWORD")), fullSet("IRON"), Optional.of("spy")),
          new KitSpec.Menu("SKELETON_SKULL", SndCopy.kitSpySummary()));

  public static final KitSpec TELEPORTER =
      kit(
          new Card(
              "teleporter",
              SndCopy.kitTeleporterName(),
              SndCopy.kitTeleporterDescription(),
              0,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("QUARTZ")
                      .named(SndCopy.kitTeleporterItemCreator(), "blue")
                      .lore("green", SndCopy.kitTeleporterItemCreatorLore()),
                  ItemSpec.of("MAP")
                      .named(SndCopy.kitTeleporterItemRemote(), "blue")
                      .lore(
                          "green",
                          SndCopy.kitTeleporterItemRemoteLoreOne(),
                          SndCopy.kitTeleporterItemRemoteLoreTwo())),
              fullSet("IRON"),
              Optional.of("teleporter")),
          new KitSpec.Menu("SPAWNER", SndCopy.kitTeleporterSummary()));

  public static final KitSpec VAMPIRE =
      kit(
          new Card(
              "vampire",
              SndCopy.kitVampireName(),
              SndCopy.kitVampireDescription(),
              180,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(SndCopy.kitVampireItemSword(), "red")
                      .enchanted("sharpness", 1)),
              fullSet("IRON"),
              Optional.of("vampire")),
          new KitSpec.Menu("RED_DYE", SndCopy.kitVampireSummary()));

  public static final KitSpec VENOM =
      kit(
          new Card(
              "venom",
              SndCopy.kitVenomName(),
              SndCopy.kitVenomDescription(),
              240,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD")
                      .named(SndCopy.kitVenomItemSword(), "dark_green")
                      .glinting()
                      .lore("gray", "", SndCopy.kitVenomItemSwordLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("GOLDEN_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("venom")),
          new KitSpec.Menu("POTION", "#4E9331", SndCopy.kitVenomSummary()));

  public static final KitSpec WARPER =
      kit(
          new Card(
              "warper",
              SndCopy.kitWarperName(),
              SndCopy.kitWarperDescription(),
              150,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD").enchanted("sharpness", 1),
                  ItemSpec.of("BLAZE_ROD").named(SndCopy.kitWarperItemWand(), "gold")),
              fullSet("IRON"),
              Optional.of("warper")),
          new KitSpec.Menu("BLAZE_ROD", SndCopy.kitWarperSummary()));

  public static final KitSpec NINJA =
      kit(
          new Card(
              "ninja",
              SndCopy.kitNinjaName(),
              SndCopy.kitNinjaDescription(),
              120,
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
          new KitSpec.Menu("ENDER_PEARL", SndCopy.kitNinjaSummary()));

  public static final KitSpec FROST =
      kit(
          new Card(
              "frost",
              SndCopy.kitFrostName(),
              SndCopy.kitFrostDescription(),
              90,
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
          new KitSpec.Menu("ICE", SndCopy.kitFrostSummary()));

  public static final KitSpec SKINNER =
      kit(
          new Card(
              "skinner",
              SndCopy.kitSkinnerName(),
              SndCopy.kitSkinnerDescription(),
              180,
              KitTier.MID,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("IRON_SWORD").enchanted("silk_touch", 1)),
              fullSet("IRON"),
              Optional.of("skinner")),
          new KitSpec.Menu("LEATHER_CHESTPLATE", "#FFDAB9", SndCopy.kitSkinnerSummary()));

  public static final KitSpec WRAITH =
      kit(
          new Card(
              "wraith",
              SndCopy.kitWraithName(),
              SndCopy.kitWraithDescription(),
              120,
              KitTier.BASIC,
              KitCategory.RANGED),
          gear(
              List.of(
                  ItemSpec.of("BOW").enchanted("infinity", 1).enchanted("power", 2),
                  ItemSpec.of("ARROW")),
              List.of(),
              Optional.of("wraith")),
          new KitSpec.Menu("TIPPED_ARROW", SndCopy.kitWraithSummary()));

  public static final KitSpec BLEEDER =
      kit(
          new Card(
              "bleeder",
              SndCopy.kitBleederName(),
              SndCopy.kitBleederDescription(),
              240,
              KitTier.ADVANCED,
              KitCategory.CLASSIC),
          gear(
              List.of(ItemSpec.of("WOODEN_SWORD").named(SndCopy.kitBleederItemSword(), "dark_red")),
              fullSet("CHAINMAIL"),
              Optional.of("bleeder")),
          new KitSpec.Menu("WOODEN_SWORD", SndCopy.kitBleederSummary()));

  public static final KitSpec EQUALITY =
      kit(
          new Card(
              "equality",
              SndCopy.kitEqualityName(),
              SndCopy.kitEqualityDescription(),
              210,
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
          new KitSpec.Menu("SMOOTH_STONE_SLAB", SndCopy.kitEqualitySummary()));

  public static final KitSpec INERTIA =
      kit(
          new Card(
              "inertia",
              SndCopy.kitInertiaName(),
              SndCopy.kitInertiaDescription(),
              210,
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
          new KitSpec.Menu("QUARTZ", SndCopy.kitInertiaSummary()));

  public static final KitSpec SACRIFICIAL =
      kit(
          new Card(
              "sacrificial",
              SndCopy.kitSacrificialName(),
              SndCopy.kitSacrificialDescription(),
              300,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("WOODEN_SWORD").enchanted("knockback", 1),
                  ItemSpec.of("RED_DYE").named(SndCopy.kitSacrificialItemMagic(), "red"),
                  ItemSpec.of("COOKED_BEEF", 10),
                  // Two shears in one slot, as Red Warfare overstacked them: each snips once.
                  ItemSpec.of("SHEARS", 2).named(SndCopy.kitSacrificialItemShears(), "red")),
              fullSet("IRON"),
              Optional.of("sacrificial")),
          new KitSpec.Menu("COOKED_BEEF", SndCopy.kitSacrificialSummary()));

  public static final KitSpec SAPPER =
      kit(
          new Card(
              "sapper",
              SndCopy.kitSapperName(),
              SndCopy.kitSapperDescription(),
              90,
              KitTier.BASIC,
              KitCategory.TACTICAL),
          gear(
              Optional.of(new FuseBonus(FuseType.BOMB_DEFUSING, 3)),
              List.of(ItemSpec.of("IRON_SWORD")),
              fullSet("CHAINMAIL"),
              Optional.of("sapper")),
          new KitSpec.Menu("SHEARS", SndCopy.kitSapperSummary()));

  public static final KitSpec SABOTEUR =
      kit(
          new Card(
              "saboteur",
              SndCopy.kitSaboteurName(),
              SndCopy.kitSaboteurDescription(),
              120,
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
          new KitSpec.Menu("REDSTONE_TORCH", SndCopy.kitSaboteurSummary()));

  public static final KitSpec SPOTTER =
      kit(
          new Card(
              "spotter",
              SndCopy.kitSpotterName(),
              SndCopy.kitSpotterDescription(),
              150,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("SPYGLASS")
                      .named(SndCopy.kitSpotterItemGlass(), "aqua")
                      .lore("green", SndCopy.kitSpotterItemGlassLore())),
              archerArmor(),
              Optional.of("spotter")),
          new KitSpec.Menu("SPYGLASS", SndCopy.kitSpotterSummary()));

  public static final KitSpec GRAPPLER =
      kit(
          new Card(
              "grappler",
              SndCopy.kitGrapplerName(),
              SndCopy.kitGrapplerDescription(),
              180,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("FISHING_ROD")
                      .named(SndCopy.kitGrapplerItemHook(), "gold")
                      .lore("green", SndCopy.kitGrapplerItemHookLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("grappler")),
          new KitSpec.Menu("FISHING_ROD", SndCopy.kitGrapplerSummary()));

  public static final KitSpec BANNERMAN =
      kit(
          new Card(
              "bannerman",
              SndCopy.kitBannermanName(),
              SndCopy.kitBannermanDescription(),
              180,
              KitTier.MID,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("WHITE_BANNER")
                      .named(SndCopy.kitBannermanItemBanner(), "gold")
                      .dyed(ItemLook.TEAM_DYE)
                      .lore("green", SndCopy.kitBannermanItemBannerLore())),
              List.of(
                  ItemSpec.armor("IRON_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("IRON_HELMET", ArmorSlot.HELMET)),
              Optional.of("bannerman")),
          new KitSpec.Menu("WHITE_BANNER", SndCopy.kitBannermanSummary()));

  public static final KitSpec ENGINEER =
      kit(
          new Card(
              "engineer",
              SndCopy.kitEngineerName(),
              SndCopy.kitEngineerDescription(),
              240,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("BRICKS")
                      .named(SndCopy.kitEngineerItemBarricade(), "gold")
                      .lore("green", SndCopy.kitEngineerItemBarricadeLore())),
              fullSet("IRON"),
              Optional.of("engineer")),
          new KitSpec.Menu("BRICKS", SndCopy.kitEngineerSummary()));

  public static final KitSpec TRACKER =
      kit(
          new Card(
              "tracker",
              SndCopy.kitTrackerName(),
              SndCopy.kitTrackerDescription(),
              240,
              KitTier.ADVANCED,
              KitCategory.RANGED),
          gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("CROSSBOW"), ItemSpec.of("ARROW", 32)),
              archerArmor(),
              Optional.of("tracker")),
          new KitSpec.Menu("CROSSBOW", SndCopy.kitTrackerSummary()));

  public static final KitSpec DECOY =
      kit(
          new Card(
              "decoy",
              SndCopy.kitDecoyName(),
              SndCopy.kitDecoyDescription(),
              270,
              KitTier.ADVANCED,
              KitCategory.TACTICAL),
          gear(
              List.of(
                  ItemSpec.of("IRON_SWORD"),
                  ItemSpec.of("ARMOR_STAND")
                      .named(SndCopy.kitDecoyItemDecoy(), "gold")
                      .lore("green", SndCopy.kitDecoyItemDecoyLore())),
              fullSet("IRON"),
              Optional.of("decoy")),
          new KitSpec.Menu("ARMOR_STAND", SndCopy.kitDecoySummary()));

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
