package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.util.List;
import java.util.Locale;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.EnchantmentStorageMeta;

/** Materializes pure {@link TreasureTable.TreasureDrop} descriptors into Paper items. */
final class TreasureMaterializer {

  private static final List<Enchantment> BOOK_POOL =
      List.of(
          Enchantment.UNBREAKING,
          Enchantment.EFFICIENCY,
          Enchantment.FORTUNE,
          Enchantment.SHARPNESS,
          Enchantment.PROTECTION,
          Enchantment.LUCK_OF_THE_SEA,
          Enchantment.LURE);

  private TreasureMaterializer() {}

  static ItemStack materialize(TreasureTable.TreasureDrop drop, RandomGenerator rng) {
    return switch (drop.kind()) {
      case MATERIAL -> materialItem(drop);
      case ENCHANTED_BOOK -> enchantedBook(rng);
      case SPELL_SCROLL -> namedRelic(Material.PAPER, "Ancient Spell Scroll", drop.amount());
      case STORM_SHARD -> namedRelic(Material.AMETHYST_SHARD, "Storm Shard", drop.amount());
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
