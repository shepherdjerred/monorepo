package com.shepherdjerred.thestorm.rwf.domain.kit;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.util.List;
import java.util.Optional;

/**
 * Eighteen additional kits, six in each play category; all participate in the existing rotation.
 */
public final class ExpansionKits {
  private ExpansionKits() {}

  public static final KitSpec DUELIST =
      kit(
          new Offer(
              "duelist",
              RwfCopy.kitDuelistName(),
              RwfCopy.kitDuelistDescription(),
              250,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("duelist")),
          new KitSpec.Menu("IRON_SWORD", RwfCopy.kitDuelistSummary()));

  public static final KitSpec KNIGHT =
      kit(
          new Offer(
              "knight",
              RwfCopy.kitKnightName(),
              RwfCopy.kitKnightDescription(),
              300,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("SHIELD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("knight")),
          new KitSpec.Menu("SHIELD", RwfCopy.kitKnightSummary()));

  public static final KitSpec RAVAGER =
      kit(
          new Offer(
              "ravager",
              RwfCopy.kitRavagerName(),
              RwfCopy.kitRavagerDescription(),
              200,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_AXE"), ItemSpec.of("GOLDEN_APPLE", 2)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("ravager")),
          new KitSpec.Menu("IRON_AXE", RwfCopy.kitRavagerSummary()));

  public static final KitSpec ACROBAT =
      kit(
          new Offer(
              "acrobat",
              RwfCopy.kitAcrobatName(),
              RwfCopy.kitAcrobatDescription(),
              250,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("FEATHER")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).enchanted("feather_falling", 2),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("acrobat")),
          new KitSpec.Menu("FEATHER", RwfCopy.kitAcrobatSummary()));

  public static final KitSpec ALCHEMIST =
      kit(
          new Offer(
              "alchemist",
              RwfCopy.kitAlchemistName(),
              RwfCopy.kitAlchemistDescription(),
              300,
              KitCategory.CLASSIC),
          new Gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("SPLASH_POTION", 3)
                      .named(RwfCopy.kitAlchemistItemFlask())
                      .potion("weakness", 0, 100)
                      .potion("slowness", 0, 100)),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("alchemist")),
          new KitSpec.Menu("SPLASH_POTION", RwfCopy.kitAlchemistSummary()));

  public static final KitSpec SCAVENGER =
      kit(
          new Offer(
              "scavenger",
              RwfCopy.kitScavengerName(),
              RwfCopy.kitScavengerDescription(),
              200,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("scavenger")),
          new KitSpec.Menu("RAW_IRON", RwfCopy.kitScavengerSummary()));

  public static final KitSpec ARBALIST =
      kit(
          new Offer(
              "arbalist",
              RwfCopy.kitArbalistName(),
              RwfCopy.kitArbalistDescription(),
              250,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("CROSSBOW").enchanted("quick_charge", 2).enchanted("piercing", 2),
                  ItemSpec.of("ARROW", 48)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("CROSSBOW", RwfCopy.kitArbalistSummary()));

  public static final KitSpec VOLLEY =
      kit(
          new Offer(
              "volley",
              RwfCopy.kitVolleyName(),
              RwfCopy.kitVolleyDescription(),
              250,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("WOODEN_SWORD"),
                  ItemSpec.of("CROSSBOW").enchanted("multishot", 1).enchanted("quick_charge", 1),
                  ItemSpec.of("ARROW", 36)),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("CROSSBOW", RwfCopy.kitVolleySummary()));

  public static final KitSpec MARKSMAN =
      kit(
          new Offer(
              "marksman",
              RwfCopy.kitMarksmanName(),
              RwfCopy.kitMarksmanDescription(),
              350,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("WOODEN_SWORD"),
                  ItemSpec.of("BOW").enchanted("power", 1).enchanted("infinity", 1),
                  ItemSpec.of("SPYGLASS"),
                  ItemSpec.of("ARROW")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("marksman")),
          new KitSpec.Menu("SPYGLASS", RwfCopy.kitMarksmanSummary()));

  public static final KitSpec WINDRUNNER =
      kit(
          new Offer(
              "windrunner",
              RwfCopy.kitWindrunnerName(),
              RwfCopy.kitWindrunnerDescription(),
              300,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("COPPER_SPEAR"),
                  ItemSpec.of("BOW").enchanted("infinity", 1),
                  ItemSpec.of("WIND_CHARGE", 4),
                  ItemSpec.of("ARROW")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("WIND_CHARGE", RwfCopy.kitWindrunnerSummary()));

  public static final KitSpec HARPOONER =
      kit(
          new Offer(
              "harpooner",
              RwfCopy.kitHarpoonerName(),
              RwfCopy.kitHarpoonerDescription(),
              300,
              KitCategory.RANGED),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("TRIDENT").enchanted("loyalty", 3)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("TRIDENT", RwfCopy.kitHarpoonerSummary()));

  public static final KitSpec FLETCHER =
      kit(
          new Offer(
              "fletcher",
              RwfCopy.kitFletcherName(),
              RwfCopy.kitFletcherDescription(),
              300,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("BOW").enchanted("power", 1),
                  ItemSpec.of("TIPPED_ARROW", 8)
                      .named(RwfCopy.kitFletcherItemArrow())
                      .potion("slowness", 0, 60),
                  ItemSpec.of("ARROW", 24)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("TIPPED_ARROW", RwfCopy.kitFletcherSummary()));

  public static final KitSpec LANCER =
      kit(
          new Offer(
              "lancer",
              RwfCopy.kitLancerName(),
              RwfCopy.kitLancerDescription(),
              300,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SPEAR"), ItemSpec.of("SHIELD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("IRON_SPEAR", RwfCopy.kitLancerSummary()));

  public static final KitSpec MACEGUARD =
      kit(
          new Offer(
              "maceguard",
              RwfCopy.kitMaceguardName(),
              RwfCopy.kitMaceguardDescription(),
              400,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("MACE"), ItemSpec.of("WIND_CHARGE", 3)),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).enchanted("feather_falling", 2),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("MACE", RwfCopy.kitMaceguardSummary()));

  public static final KitSpec QUARTERMASTER =
      kit(
          new Offer(
              "quartermaster",
              RwfCopy.kitQuartermasterName(),
              RwfCopy.kitQuartermasterDescription(),
              250,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("BUNDLE", 3)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("quartermaster")),
          new KitSpec.Menu("BUNDLE", RwfCopy.kitQuartermasterSummary()));

  public static final KitSpec WARDEN =
      kit(
          new Offer(
              "warden",
              RwfCopy.kitWardenName(),
              RwfCopy.kitWardenDescription(),
              350,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("CALIBRATED_SCULK_SENSOR")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("warden")),
          new KitSpec.Menu("CALIBRATED_SCULK_SENSOR", RwfCopy.kitWardenSummary()));

  public static final KitSpec SMOKESCREEN =
      kit(
          new Offer(
              "smokescreen",
              RwfCopy.kitSmokescreenName(),
              RwfCopy.kitSmokescreenDescription(),
              400,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("GRAY_DYE")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("smokescreen")),
          new KitSpec.Menu("GRAY_DYE", RwfCopy.kitSmokescreenSummary()));

  public static final KitSpec TACTICIAN =
      kit(
          new Offer(
              "tactician",
              RwfCopy.kitTacticianName(),
              RwfCopy.kitTacticianDescription(),
              300,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("GOAT_HORN")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("tactician")),
          new KitSpec.Menu("GOAT_HORN", RwfCopy.kitTacticianSummary()));

  public static final List<KitSpec> ALL =
      List.of(
          DUELIST,
          KNIGHT,
          RAVAGER,
          ACROBAT,
          ALCHEMIST,
          SCAVENGER,
          ARBALIST,
          VOLLEY,
          MARKSMAN,
          WINDRUNNER,
          HARPOONER,
          FLETCHER,
          LANCER,
          MACEGUARD,
          QUARTERMASTER,
          WARDEN,
          SMOKESCREEN,
          TACTICIAN);

  private record Offer(
      String id, String name, String description, int price, KitCategory category) {}

  private record Gear(List<ItemSpec> hotbar, List<ItemSpec> armor, Optional<String> ability) {}

  private static KitSpec kit(Offer offer, Gear gear, KitSpec.Menu menu) {
    var tier =
        offer.price() <= 200
            ? KitTier.BASIC
            : offer.price() <= 350 ? KitTier.MID : KitTier.ADVANCED;
    return new KitSpec(
        offer.id(),
        offer.name(),
        offer.description(),
        offer.price(),
        tier,
        offer.category(),
        KitAvailability.PURCHASE,
        Optional.empty(),
        gear.hotbar(),
        gear.armor(),
        gear.ability(),
        menu);
  }
}
