package com.shepherdjerred.thestorm.arena.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.domain.game.Phase;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Random;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.attribute.Attribute;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class CarePackagesTest {

  private ServerMock server;
  private Keys keys;
  private CarePackages carePackages;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    var plugin = MockBukkit.createMockPlugin();
    keys = new Keys(plugin);
    var world = mock(ArenaWorld.class);
    var context = mock(PaperContext.class);
    when(context.plugin()).thenReturn(plugin);
    when(context.server()).thenReturn(server);
    when(context.random()).thenReturn(new Random(17L));
    when(context.time())
        .thenReturn(Clock.fixed(Instant.parse("2026-12-21T12:00:00Z"), ZoneOffset.UTC));
    carePackages = new CarePackages(world, context, keys);
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void ordinaryJoinRetainsSurvivalAbsorption() {
    var player = server.addPlayer("Alice");
    player.setAbsorptionAmount(4);
    new CarePackageAttributes(MockBukkit.createMockPlugin("Other")).sweep(player);
    assertThat(player.getAbsorptionAmount()).isEqualTo(4);
  }

  @Test
  void carePackageDropsTaggedCrateOpensMenuRerollsClaimsAndCleansUp() {
    var alice = server.addPlayer("Alice");

    carePackages.grantCarePackage(alice, 5, false);

    var hasCrate =
        java.util.Arrays.stream(alice.getInventory().getContents())
            .anyMatch(item -> item != null && keys.isCarePackage(item));
    assertThat(hasCrate).isTrue();
    assertThat(carePackages.open(alice)).isTrue();

    var top = requireNonNull(alice.getOpenInventory().getTopInventory());
    assertThat(carePackages.ownsMenu(alice.getUniqueId(), top)).isTrue();
    var initialFirst = requireNonNull(top.getItem(CarePackageMenu.CHOICE_SLOTS[0])).getType();

    // Reroll replaces choices in-place and spends the starting reroll token.
    carePackages.click(alice, top, CarePackageMenu.REROLL_SLOT);
    assertThat(requireNonNull(top.getItem(CarePackageMenu.REROLL_SLOT)).getType())
        .isEqualTo(Material.BARRIER);
    assertThat(requireNonNull(top.getItem(CarePackageMenu.CHOICE_SLOTS[0])).getType())
        .isNotEqualTo(initialFirst);

    // Claiming option 0 closes the menu and consumes the crate.
    carePackages.click(alice, top, CarePackageMenu.CHOICE_SLOTS[0]);
    var remainingCrate =
        java.util.Arrays.stream(alice.getInventory().getContents())
            .anyMatch(item -> item != null && keys.isCarePackage(item));
    assertThat(remainingCrate).isFalse();
    assertThat(carePackages.state(alice.getUniqueId()).pendingCount()).isZero();
  }

  @Test
  void theCrateGoesToTheHotbarEvenWhenItIsFull() {
    var alice = server.addPlayer("Alice");
    for (var slot = 0; slot < 9; slot++) {
      alice.getInventory().setItem(slot, ItemStack.of(Material.IRON_SWORD));
    }

    carePackages.grantCarePackage(alice, 5, false);

    assertThat(keys.isCarePackage(requireNonNull(alice.getInventory().getItem(8)))).isTrue();
    assertThat(requireNonNull(alice.getInventory().getItem(9)).getType())
        .isEqualTo(Material.IRON_SWORD);
  }

  @Test
  void theCountdownShowsOnlyWhileAPerkWaitsToBePicked() {
    var alice = server.addPlayer("Alice");
    var now = Instant.parse("2026-12-21T12:00:00Z");
    var pause = new Phase.Intermission(6, now.plusSeconds(20));

    carePackages.tick(List.of(alice), pause, now);
    assertThat(alice.nextActionBar()).isNull();

    carePackages.grantCarePackage(alice, 5, false);
    carePackages.tick(List.of(alice), pause, now.plusMillis(250));
    assertThat(
            PlainTextComponentSerializer.plainText()
                .serialize(requireNonNull(alice.nextActionBar())))
        .isEqualTo("Pick your perk · next wave in 20s");
  }

  @Test
  void bossHeartContainerAndPerksStripAllTransientModifiersOnLeave() {
    var alice = server.addPlayer("Alice");

    carePackages.grantHeartContainer(alice, 10);
    carePackages.grantHeartContainer(alice, 20);

    var maxAttr = requireNonNull(alice.getAttribute(Attribute.MAX_HEALTH));
    assertThat(maxAttr.getValue()).isEqualTo(24.0);
    assertThat(alice.getHealth()).isEqualTo(24.0);
    assertThat(carePackages.state(alice.getUniqueId()).rerolls()).isEqualTo(3);

    // Also verify Gladiator's Satchel grants tagged arena items and absorption.
    carePackages.combat().grantSatchel(alice);
    assertThat(alice.getInventory().contains(Material.TOTEM_OF_UNDYING)).isTrue();
    assertThat(alice.getAbsorptionAmount()).isGreaterThanOrEqualTo(8.0);

    carePackages.leave(alice.getUniqueId());

    assertThat(maxAttr.getValue()).isEqualTo(20.0);
    assertThat(alice.getHealth()).isLessThanOrEqualTo(20.0);
    assertThat(alice.getAbsorptionAmount()).isZero();
    assertThat(
            maxAttr.getModifiers().stream()
                .filter(m -> m.getKey().getKey().startsWith("care_package_"))
                .toList())
        .isEmpty();
    assertThat(carePackages.state(alice.getUniqueId()).owned())
        .doesNotContain(CarePackagePerk.COLOSSUS_FRAME);
  }
}
