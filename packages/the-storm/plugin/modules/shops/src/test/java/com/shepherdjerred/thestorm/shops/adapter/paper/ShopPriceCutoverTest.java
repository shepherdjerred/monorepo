package com.shepherdjerred.thestorm.shops.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.shops.app.ShopRegistry;
import com.shepherdjerred.thestorm.shops.domain.price.ShopPrices;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Sign;
import org.junit.jupiter.api.Test;

final class ShopPriceCutoverTest extends ShopsFixture {
  private static final Instant CUTOVER = Instant.parse("2026-12-13T09:00:00Z");

  @Test
  void firstReadAfterCutoverConvertsAnUnloadedSignAndMarksItAcrossRestarts() throws Exception {
    var owner = player("Alice", 1);
    var sign = shop(owner, chest(32), "", "16", "B 107:S 1", "coal");
    var original = storedShops().getFirst();
    assertThat(blocks().shopAtSign(sign)).contains(original);
    world.unloadChunk(2, 0);

    var converted = original.withPrices(ShopPrices.both(43, 1));
    var after = duringCutover();
    assertThat(after.shopAtSign(sign)).isEmpty();
    assertThat(world.isChunkLoaded(2, 0)).isFalse();
    world.loadChunk(2, 0);
    assertThat(after.shopAtSign(sign)).contains(converted);
    assertThat(ShopBlocks.lines((Sign) sign.getState()).prices()).isEqualTo("B 43:S 1");
    assertThat(duringCutover().shopAtSign(sign)).contains(converted);
    assertThatThrownBy(() -> blocks().shopAtSign(sign)).hasMessageContaining("invalid price epoch");
  }

  @Test
  void restoredPricesAreStampedTogetherWithTheVisibleLine() throws Exception {
    var owner = player("Alice", 1);
    var sign = shop(owner, chest(0), "", "16", "S 104", "coal");
    var authored = storedShops().getFirst().withPrices(ShopPrices.sellOnly(42));
    duringCutover().restorePrices(sign, authored);

    assertThat(duringCutover().shopAtSign(sign)).contains(authored);
    assertThat(ShopBlocks.lines((Sign) sign.getState()).prices()).isEqualTo("S 42");
  }

  @Test
  void freshlyAuthoredPricesStayInTheirOriginalDenomination() throws Exception {
    var owner = player("Alice", 1);
    var sign = shop(owner, chest(0), "", "16", "B 107", "coal");
    var authored = storedShops().getFirst();
    assertThat(duringCutover().stamp(sign, authored)).isTrue();

    assertThat(duringCutover().shopAtSign(sign)).contains(authored);
  }

  @Test
  void aFreshShopCanBeReadBeforeItsScheduledIdentityStamp() throws Exception {
    var owner = player("Alice", 1);
    var sign = shop(owner, chest(0), "", "16", "B 107", "coal");
    var authored = storedShops().getFirst();
    var state = (Sign) sign.getState();
    state.getPersistentDataContainer().remove(new NamespacedKey(plugin, "shop_id"));
    state.getPersistentDataContainer().remove(new NamespacedKey(plugin, "shop_owner_kind"));
    assertThat(state.update()).isTrue();
    var blocks =
        new ShopBlocks(
            plugin, new ShopRegistry(List.of(authored), authored.id()), Set.of(Material.CHEST));
    blocks.activatePriceCutover(Optional.of(authored.createdAt().minusSeconds(1)));

    assertThat(blocks.shopAtSign(sign)).contains(authored);
    assertThat(ShopBlocks.lines((Sign) sign.getState()).prices()).isEqualTo("B 107");
  }

  private ShopBlocks duringCutover() {
    var blocks = blocks();
    blocks.activatePriceCutover(Optional.of(CUTOVER));
    return blocks;
  }

  private ShopBlocks blocks() {
    return new ShopBlocks(plugin, new ShopRegistry(List.of(), 0), Set.of(Material.CHEST));
  }
}
