package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.util.ArrayList;
import java.util.random.RandomGenerator;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

final class DiscoveryListenerTest {
  private final Harness harness = new Harness();
  private final SpellItems items = new SpellItems(harness.plugin, harness.config);

  private final DiscoveryListener listener =
      new DiscoveryListener(items, new Say("Spells"), RandomGenerator.getDefault());

  @AfterEach
  void close() {
    harness.close();
  }

  @Test
  void readingUpdatesTheExactHandAndLearnedStateTogether() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 2).orElseThrow();
    var inventory = player.getInventory();
    inventory.setItemInMainHand(book);
    inventory.setItemInOffHand(book.clone());

    var read = new PlayerItemConsumeEvent(player, book, EquipmentSlot.OFF_HAND);
    listener.onRead(read);

    assertThat(read.isCancelled()).isTrue();
    assertThat(inventory.getItemInOffHand().getAmount()).isOne();
    assertThat(inventory.getItemInMainHand().getAmount()).isEqualTo(2);
    assertThat(Access.learned(player, SpellKind.BLINK)).isTrue();

    var duplicate = new PlayerItemConsumeEvent(player, book.asQuantity(1), EquipmentSlot.OFF_HAND);
    listener.onRead(duplicate);

    assertThat(duplicate.isCancelled()).isTrue();
    assertThat(inventory.getItemInOffHand().getAmount()).isOne();
  }

  @Test
  void staleConsumeEventDoesNotTeachOrConsumeASpareBook() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 1).orElseThrow();
    player.getInventory().setItemInMainHand(book);

    listener.onRead(new PlayerItemConsumeEvent(player, book, EquipmentSlot.OFF_HAND));

    assertThat(Access.learned(player, SpellKind.BLINK)).isFalse();
    assertThat(player.getInventory().getItemInMainHand()).isEqualTo(book);
  }

  @Test
  void anotherPluginsVetoPreventsLearningAndKeepsTheBook() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 1).orElseThrow();
    player.getInventory().setItemInMainHand(book);
    harness.server.getPluginManager().registerEvents(listener, harness.plugin);
    harness.server.getPluginManager().registerEvents(new Veto(), harness.plugin);

    var event = new PlayerItemConsumeEvent(player, book, EquipmentSlot.HAND);
    harness.server.getPluginManager().callEvent(event);

    assertThat(event.isCancelled()).isTrue();
    assertThat(Access.learned(player, SpellKind.BLINK)).isFalse();
    assertThat(player.getInventory().getItemInMainHand()).isEqualTo(book);
  }

  static final class Veto implements Listener {
    @EventHandler(priority = EventPriority.HIGHEST)
    void veto(PlayerItemConsumeEvent event) {
      event.setCancelled(true);
    }
  }

  @Test
  void aPlayerKilledHostileMobCanDropADiscoveryBook() {
    var player = harness.server.addPlayer();
    var monster =
        (LivingEntity)
            harness.world.spawnEntity(new Location(harness.world, 0, 64, 0), EntityType.ZOMBIE);
    var drops = new ArrayList<ItemStack>();
    monster.setKiller(player);
    var death =
        new EntityDeathEvent(
            monster,
            DamageSource.builder(DamageType.PLAYER_ATTACK).withCausingEntity(player).build(),
            drops);
    RandomGenerator rng =
        new RandomGenerator() {
          @Override
          public long nextLong() {
            return 0;
          }

          @Override
          public int nextInt(int bound) {
            return 0;
          }
        };
    new DiscoveryListener(items, new Say("Spells"), rng).onDeath(death);
    assertThat(drops)
        .singleElement()
        .satisfies(drop -> {
          assertThat(items.identify(drop))
              .hasValueSatisfying(
                  identity -> assertThat(identity).isInstanceOf(SpellIdentity.Book.class));
          assertThat(items.discoverableSpellIds()).contains(items.spellOf(drop).orElseThrow());
        });
  }
}
