package com.shepherdjerred.thestorm.snd.domain.kit;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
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
              SndCopy.kitDuelistName(),
              SndCopy.kitDuelistDescription(),
              150,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("duelist")),
          new KitSpec.Menu("IRON_SWORD", SndCopy.kitDuelistSummary()));

  public static final KitSpec KNIGHT =
      kit(
          new Offer(
              "knight",
              SndCopy.kitKnightName(),
              SndCopy.kitKnightDescription(),
              180,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("SHIELD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("knight")),
          new KitSpec.Menu("SHIELD", SndCopy.kitKnightSummary()));

  public static final KitSpec RAVAGER =
      kit(
          new Offer(
              "ravager",
              SndCopy.kitRavagerName(),
              SndCopy.kitRavagerDescription(),
              120,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_AXE"), ItemSpec.of("GOLDEN_APPLE", 2)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("ravager")),
          new KitSpec.Menu("IRON_AXE", SndCopy.kitRavagerSummary()));

  public static final KitSpec ACROBAT =
      kit(
          new Offer(
              "acrobat",
              SndCopy.kitAcrobatName(),
              SndCopy.kitAcrobatDescription(),
              150,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("FEATHER")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).enchanted("feather_falling", 2),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("acrobat")),
          new KitSpec.Menu("FEATHER", SndCopy.kitAcrobatSummary()));

  public static final KitSpec ALCHEMIST =
      kit(
          new Offer(
              "alchemist",
              SndCopy.kitAlchemistName(),
              SndCopy.kitAlchemistDescription(),
              180,
              KitCategory.CLASSIC),
          new Gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("SPLASH_POTION", 3)
                      .named(SndCopy.kitAlchemistItemFlask())
                      .potion("weakness", 0, 100)
                      .potion("slowness", 0, 100)),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("alchemist")),
          new KitSpec.Menu("SPLASH_POTION", SndCopy.kitAlchemistSummary()));

  public static final KitSpec SCAVENGER =
      kit(
          new Offer(
              "scavenger",
              SndCopy.kitScavengerName(),
              SndCopy.kitScavengerDescription(),
              120,
              KitCategory.CLASSIC),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("scavenger")),
          new KitSpec.Menu("RAW_IRON", SndCopy.kitScavengerSummary()));

  public static final KitSpec ARBALIST =
      kit(
          new Offer(
              "arbalist",
              SndCopy.kitArbalistName(),
              SndCopy.kitArbalistDescription(),
              150,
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
          new KitSpec.Menu("CROSSBOW", SndCopy.kitArbalistSummary()));

  public static final KitSpec VOLLEY =
      kit(
          new Offer(
              "volley",
              SndCopy.kitVolleyName(),
              SndCopy.kitVolleyDescription(),
              150,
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
          new KitSpec.Menu("CROSSBOW", SndCopy.kitVolleySummary()));

  public static final KitSpec MARKSMAN =
      kit(
          new Offer(
              "marksman",
              SndCopy.kitMarksmanName(),
              SndCopy.kitMarksmanDescription(),
              210,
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
          new KitSpec.Menu("SPYGLASS", SndCopy.kitMarksmanSummary()));

  public static final KitSpec WINDRUNNER =
      kit(
          new Offer(
              "windrunner",
              SndCopy.kitWindrunnerName(),
              SndCopy.kitWindrunnerDescription(),
              180,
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
          new KitSpec.Menu("WIND_CHARGE", SndCopy.kitWindrunnerSummary()));

  public static final KitSpec HARPOONER =
      kit(
          new Offer(
              "harpooner",
              SndCopy.kitHarpoonerName(),
              SndCopy.kitHarpoonerDescription(),
              180,
              KitCategory.RANGED),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("TRIDENT").enchanted("loyalty", 3)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("TRIDENT", SndCopy.kitHarpoonerSummary()));

  public static final KitSpec FLETCHER =
      kit(
          new Offer(
              "fletcher",
              SndCopy.kitFletcherName(),
              SndCopy.kitFletcherDescription(),
              180,
              KitCategory.RANGED),
          new Gear(
              List.of(
                  ItemSpec.of("STONE_SWORD"),
                  ItemSpec.of("BOW").enchanted("power", 1),
                  ItemSpec.of("TIPPED_ARROW", 8)
                      .named(SndCopy.kitFletcherItemArrow())
                      .potion("slowness", 0, 60),
                  ItemSpec.of("ARROW", 24)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("IRON_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("IRON_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("TIPPED_ARROW", SndCopy.kitFletcherSummary()));

  public static final KitSpec LANCER =
      kit(
          new Offer(
              "lancer",
              SndCopy.kitLancerName(),
              SndCopy.kitLancerDescription(),
              180,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SPEAR"), ItemSpec.of("SHIELD")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("IRON_SPEAR", SndCopy.kitLancerSummary()));

  public static final KitSpec MACEGUARD =
      kit(
          new Offer(
              "maceguard",
              SndCopy.kitMaceguardName(),
              SndCopy.kitMaceguardDescription(),
              240,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("MACE"), ItemSpec.of("WIND_CHARGE", 3)),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS).enchanted("feather_falling", 2),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.empty()),
          new KitSpec.Menu("MACE", SndCopy.kitMaceguardSummary()));

  public static final KitSpec QUARTERMASTER =
      kit(
          new Offer(
              "quartermaster",
              SndCopy.kitQuartermasterName(),
              SndCopy.kitQuartermasterDescription(),
              150,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("BUNDLE", 3)),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("quartermaster")),
          new KitSpec.Menu("BUNDLE", SndCopy.kitQuartermasterSummary()));

  public static final KitSpec WARDEN =
      kit(
          new Offer(
              "warden",
              SndCopy.kitWardenName(),
              SndCopy.kitWardenDescription(),
              210,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("CALIBRATED_SCULK_SENSOR")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("warden")),
          new KitSpec.Menu("CALIBRATED_SCULK_SENSOR", SndCopy.kitWardenSummary()));

  public static final KitSpec SMOKESCREEN =
      kit(
          new Offer(
              "smokescreen",
              SndCopy.kitSmokescreenName(),
              SndCopy.kitSmokescreenDescription(),
              240,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("STONE_SWORD"), ItemSpec.of("GRAY_DYE")),
              List.of(
                  ItemSpec.armor("LEATHER_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("LEATHER_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("LEATHER_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("smokescreen")),
          new KitSpec.Menu("GRAY_DYE", SndCopy.kitSmokescreenSummary()));

  public static final KitSpec TACTICIAN =
      kit(
          new Offer(
              "tactician",
              SndCopy.kitTacticianName(),
              SndCopy.kitTacticianDescription(),
              180,
              KitCategory.TACTICAL),
          new Gear(
              List.of(ItemSpec.of("IRON_SWORD"), ItemSpec.of("GOAT_HORN")),
              List.of(
                  ItemSpec.armor("CHAINMAIL_BOOTS", ArmorSlot.BOOTS),
                  ItemSpec.armor("CHAINMAIL_LEGGINGS", ArmorSlot.LEGGINGS),
                  ItemSpec.armor("CHAINMAIL_CHESTPLATE", ArmorSlot.CHESTPLATE),
                  ItemSpec.armor("CHAINMAIL_HELMET", ArmorSlot.HELMET)),
              Optional.of("tactician")),
          new KitSpec.Menu("GOAT_HORN", SndCopy.kitTacticianSummary()));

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
    var tier = KitTier.forPrice(offer.price());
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
