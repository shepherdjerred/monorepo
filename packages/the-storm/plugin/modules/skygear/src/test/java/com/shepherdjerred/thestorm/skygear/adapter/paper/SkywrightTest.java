package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.ui.menu.MenuHolder;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.inventory.Inventory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Before Skylands opens, only players who may enter it can trade. */
final class SkywrightTest {
  private final Harness harness = new Harness();
  private final PlayerMock player = harness.player("Visitor");
  private final WorldEntry entry = new WorldEntry();
  private final Travellers travellers = new Travellers(harness.runtime, harness.store);
  private final Skywright skywright =
      new Skywright(
          entry,
          "skylands",
          new TradeDesk(
              harness.runtime, harness.items, travellers, new Menus(harness.plugin, harness.main)));

  @BeforeEach
  void setUp() {
    travellers.load(List.of());
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  /** Skylands refuses everyone but {@code listed}. */
  private void skylands(boolean open, String listed) {
    entry.restrict(
        "skylands",
        new WorldEntry.Rule() {
          @Override
          public Optional<WorldEntry.Refusal> refusal(String name) {
            return name.equals(listed)
                ? Optional.empty()
                : Optional.of(new WorldEntry.Refusal(Component.text("Not yet"), true));
          }

          @Override
          public boolean open() {
            return open;
          }
        });
  }

  private boolean trading() {
    // The mock has no top inventory until a window opens.
    return Optional.ofNullable(player.getOpenInventory().getTopInventory())
        .map(Inventory::getHolder)
        .filter(MenuHolder.class::isInstance)
        .isPresent();
  }

  private int charms() {
    return harness.count(player.getInventory(), GearKind.WIND_CHARM);
  }

  @Test
  void beforeLaunchAStrangerHearsOneLineAndGetsNothing() {
    skylands(false, "Tester");

    skywright.trade(player);

    var heard = player.nextComponentMessage();
    assertThat(heard).isNotNull();
    assertThat(PlainTextComponentSerializer.plainText().serialize(heard))
        .contains(SkygearCopy.tradeNotOpen());
    assertThat(player.nextComponentMessage()).isNull();
    assertThat(trading()).isFalse();
    assertThat(charms()).isZero();
    assertThat(travellers.gifted(player.getUniqueId())).isFalse();
  }

  @Test
  void beforeLaunchAPlayerWhoMayEnterTrades() {
    skylands(false, "Visitor");

    skywright.trade(player);

    assertThat(trading()).isTrue();
    assertThat(charms()).isEqualTo(1);
  }

  @Test
  void afterLaunchAPlayerWhoStillHasToEarnEntryTrades() {
    skylands(true, "Somebody else");

    skywright.trade(player);

    assertThat(trading()).isTrue();
    assertThat(charms()).isEqualTo(1);
  }
}
