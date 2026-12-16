package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.EnchantmentStorageMeta;

/** Materializes pure {@link TreasureTable.TreasureDrop} descriptors into Paper items. */
public final class TreasureMaterializer {

  /** Creates a real Storm spell scroll stack, or empty when unavailable. */
  @FunctionalInterface
  public interface SpellScrollFactory {
    Optional<ItemStack> create(int amount, RandomGenerator rng);
  }

  /** Creates a real Storm Shard stack, or empty when unavailable. */
  @FunctionalInterface
  public interface StormShardFactory {
    Optional<ItemStack> create(int amount);
  }

  private static final List<Enchantment> BOOK_POOL =
      List.of(
          Enchantment.UNBREAKING,
          Enchantment.EFFICIENCY,
          Enchantment.FORTUNE,
          Enchantment.SHARPNESS,
          Enchantment.PROTECTION,
          Enchantment.LUCK_OF_THE_SEA,
          Enchantment.LURE);

  private static final TreasureMaterializer DEFAULT =
      new TreasureMaterializer((_, _) -> Optional.empty(), _ -> Optional.empty());

  private final SpellScrollFactory spellScrollFactory;
  private final SpellScrollFactory spellbookFactory;
  private final StormShardFactory stormShardFactory;

  public TreasureMaterializer(
      SpellScrollFactory spellScrollFactory, StormShardFactory stormShardFactory) {
    this(spellScrollFactory, stormShardFactory, (_, _) -> Optional.empty());
  }

  public TreasureMaterializer(
      SpellScrollFactory spellScrollFactory,
      StormShardFactory stormShardFactory,
      SpellScrollFactory spellbookFactory) {
    this.spellScrollFactory = spellScrollFactory;
    this.stormShardFactory = stormShardFactory;
    this.spellbookFactory = spellbookFactory;
  }

  public static TreasureMaterializer defaults() {
    return DEFAULT;
  }

  public ItemStack materialize(TreasureTable.TreasureDrop drop, RandomGenerator rng) {
    return switch (drop.kind()) {
      case MATERIAL -> materialItem(drop);
      case ENCHANTED_BOOK -> enchantedBook(rng);
      case SPELL_SCROLL ->
          spellScrollFactory
              .create(drop.amount(), rng)
              .orElseGet(
                  () -> namedRelic(Material.PAPER, SkillsCopy.relicSpellScroll(), drop.amount()));
      case SPELLBOOK ->
          spellbookFactory.create(drop.amount(), rng).orElseGet(() -> enchantedBook(rng));
      case STORM_SHARD ->
          stormShardFactory
              .create(drop.amount())
              .orElseGet(() ->
                  namedRelic(Material.AMETHYST_SHARD, SkillsCopy.relicStormShard(), drop.amount()));
    };
  }

  private static ItemStack materialItem(TreasureTable.TreasureDrop drop) {
    var material = Material.matchMaterial(drop.itemKey().toUpperCase(Locale.ROOT));
    return new ItemStack(material == null ? Material.EMERALD : material, drop.amount());
  }

  private static ItemStack enchantedBook(RandomGenerator rng) {
    var book = new ItemStack(Material.ENCHANTED_BOOK, 1);
    if (book.getItemMeta() instanceof EnchantmentStorageMeta meta) {
      var enchant = BOOK_POOL.get(rng.nextInt(BOOK_POOL.size()));
      meta.addStoredEnchant(enchant, 1, true);
      book.setItemMeta(meta);
    }
    return book;
  }

  private static ItemStack namedRelic(Material base, String name, int amount) {
    var item = new ItemStack(base, amount);
    var meta = item.getItemMeta();
    if (meta != null) {
      meta.displayName(Component.text(name));
      item.setItemMeta(meta);
    }
    return item;
  }
}
