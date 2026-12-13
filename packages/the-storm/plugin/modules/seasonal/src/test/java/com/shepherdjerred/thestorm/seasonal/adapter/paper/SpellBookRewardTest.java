package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class SpellBookRewardTest {
  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void validatesDiscoverySpellsAndDeliversTheirBooks() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    SpellScrolls spells =
        new SpellScrolls() {
          @Override
          public Set<String> spellIds() {
            return Set.of("fear", "haste");
          }

          @Override
          public Set<String> discoverableSpellIds() {
            return Set.of("fear");
          }

          @Override
          public OptionalInt tier(String id) {
            return OptionalInt.of(1);
          }

          @Override
          public Optional<ItemStack> scroll(String id, int amount) {
            return Optional.empty();
          }

          @Override
          public Optional<ItemStack> book(String id, int amount) {
            return id.equals("fear")
                ? Optional.of(new ItemStack(Material.WRITTEN_BOOK, amount))
                : Optional.empty();
          }

          @Override
          public Optional<String> spellOf(ItemStack item) {
            return Optional.empty();
          }
        };
    var giver =
        new RewardGiver(
            new RewardGiver.Ports(
                Optional.empty(), Optional.of(spells), Optional.empty(), Optional.empty()));
    var reward = new Reward.SpellBook("fear");
    giver.validate("event", reward);
    assertThatThrownBy(() -> giver.validate("event", new Reward.SpellBook("haste")))
        .isInstanceOf(IllegalStateException.class);
    var claim = new SeasonalStore.Claim("event", 2026, "hunt", List.of(reward));
    giver.give(player, giver.prepare(claim));
    assertThat(player.getInventory().contains(Material.WRITTEN_BOOK)).isTrue();
  }

  @Test
  void failedBookPreparationDoesNotDeliverEarlierItems() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var giver =
        new RewardGiver(
            new RewardGiver.Ports(
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty()));
    var claim =
        new SeasonalStore.Claim(
            "event",
            2026,
            "hunt",
            List.of(new Reward.Item("DIAMOND", 1), new Reward.SpellBook("fear")));
    assertThatThrownBy(() -> giver.prepare(claim))
        .isInstanceOf(java.util.NoSuchElementException.class);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isFalse();
  }
}
