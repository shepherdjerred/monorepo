package com.shepherdjerred.thestorm.arena.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.domain.kit.ArenaClass;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import com.shepherdjerred.thestorm.arena.domain.kit.GearProgression;
import com.shepherdjerred.thestorm.arena.domain.kit.ItemSpec;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.inventory.meta.Damageable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class KitOutfitterTest {

  private ServerMock server;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  private static ItemSpec spec(String material, int amount) {
    return new ItemSpec(
        material, amount, Optional.empty(), Map.of(), Optional.empty(), Optional.empty());
  }

  @Test
  void foodStillStacksAfterAWaveUpgradeRepairsTheKit() {
    var keys = new Keys(MockBukkit.createMockPlugin());
    var swordSpec = spec("IRON_SWORD", 1);
    var beef = spec("COOKED_BEEF", 8);
    var kit = new ArenaClass("Knight", false, List.of(swordSpec, beef), List.of(beef), Map.of(), 0);
    var outfitter =
        new KitOutfitter(
            new ClassBook(Map.of("knight", kit)),
            ItemFactory.build(
                keys,
                List.of(GearProgression.at(swordSpec, 1), GearProgression.at(swordSpec, 2), beef)));
    var player = server.addPlayer("Alice");

    outfitter.equip(player, "knight");
    var sword = requireNonNull(player.getInventory().getItem(0));
    sword.editMeta(Damageable.class, meta -> meta.setDamage(40));

    outfitter.upgrade(player, "knight", 2);

    var stacks =
        Arrays.stream(player.getInventory().getContents())
            .filter(item -> item != null && item.getType() == Material.COOKED_BEEF)
            .toList();
    assertThat(stacks).as("one merged stack of beef").hasSize(1);
    assertThat(stacks.getFirst().getAmount()).isEqualTo(16);
    assertThat(((Damageable) stacks.getFirst().getItemMeta()).hasDamage())
        .as("food carries no damage component")
        .isFalse();
    assertThat(
            ((Damageable) requireNonNull(player.getInventory().getItem(0)).getItemMeta())
                .getDamage())
        .as("the sword is still repaired")
        .isZero();
  }
}
