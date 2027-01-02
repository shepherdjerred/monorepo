package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.fishing.CatchTable;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.function.IntFunction;
import java.util.random.RandomGenerator;
import org.bukkit.inventory.ItemStack;

/** What the void holds, and how to make each of it. */
final class VoidStock {

  private final CatchTable table;
  private final Map<String, IntFunction<ItemStack>> makers = new HashMap<>();
  private final RandomGenerator random;

  VoidStock(FishingConfig config, Prizes prizes, RandomGenerator random) {
    this.table = new CatchTable(config);
    this.random = random;
    config.catches().forEach(each -> makers.put(each.item(), prizes.maker(each.item())));
  }

  /** What comes up on a rod with {@code luck} levels of Luck of the Sea. */
  ItemStack draw(int luck) {
    var caught = table.draw(luck, random);
    return Objects.requireNonNull(makers.get(caught.item()))
        .apply(CatchTable.amount(caught, random));
  }
}
