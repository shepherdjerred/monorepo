package com.shepherdjerred.thestorm.shops.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.shops.domain.price.ShopPrices;
import com.shepherdjerred.thestorm.shops.domain.shop.BlockPos;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import java.nio.ByteBuffer;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class ShopArchiveStockModeTest {
  private static final Instant CUTOVER = Instant.parse("2026-12-13T09:00:00Z");

  private static SignShop shop(boolean finite) {
    var position = new BlockPos(new UUID(9, 9), 0, 64, 0);
    return new SignShop(
        1,
        position,
        Optional.of(position),
        new ShopOwner.Admin(finite),
        1,
        ShopPrices.buyOnly(10),
        Optional.empty(),
        Instant.EPOCH);
  }

  @Test
  void custodyStockModeSurvivesPackingAndUnpacking() {
    var original = shop(true);
    var archive = ShopArchive.encode(List.of(original));
    assertThat(ByteBuffer.wrap(archive).getInt()).isEqualTo(3);
    var recovered = ShopArchive.decode(archive);
    assertThat(recovered).containsExactly(original);
    assertThat(recovered.getFirst().unlimitedStock()).isFalse();
  }

  @Test
  void versionTwoAdminShopsKeepUnlimitedStockEvenWithAContainer() {
    var original = shop(false);
    var archive = ShopArchive.encode(List.of(original));
    ByteBuffer.wrap(archive).putInt(2);
    var recovered = ShopArchive.decode(archive);
    assertThat(recovered).containsExactly(original);
    assertThat(recovered.getFirst().unlimitedStock()).isTrue();
  }

  @Test
  void legacyPlayerAndTownArchivesConvertOnlyAfterTheCutover() {
    var position = new BlockPos(new UUID(9, 9), 0, 64, 0);
    var owner = new UUID(4, 4);
    var player =
        new SignShop(
            1,
            position,
            Optional.of(position),
            new ShopOwner.Player(owner, "Alice"),
            1,
            ShopPrices.both(107, 1),
            Optional.empty(),
            Instant.EPOCH);
    var town =
        new SignShop(
            2,
            position,
            Optional.of(position),
            new ShopOwner.Town(owner, "Aegis"),
            1,
            ShopPrices.sellOnly(104),
            Optional.empty(),
            Instant.EPOCH);
    var admin = shop(true);
    var legacy = ShopArchive.encode(List.of(player, town, admin));

    assertThat(ShopArchive.decode(legacy)).containsExactly(player, town, admin);
    var recovered = ShopArchive.decode(legacy, Optional.of(CUTOVER));
    assertThat(recovered)
        .containsExactly(
            player.withPrices(ShopPrices.both(43, 1)),
            town.withPrices(ShopPrices.sellOnly(42)),
            admin);
    var updated = ShopArchive.encode(recovered, Optional.of(CUTOVER));
    assertThat(ByteBuffer.wrap(updated).getInt()).isEqualTo(4);
    assertThat(ShopArchive.decode(updated, Optional.of(CUTOVER))).isEqualTo(recovered);
    assertThatThrownBy(() -> ShopArchive.decode(updated)).hasMessageContaining("receipt");
    assertThat(ShopArchive.decode(legacy)).containsExactly(player, town, admin);
  }
}
