package com.shepherdjerred.thestorm.snd;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffectType;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** State established by the harness's loaded player fixture and restored after a match. */
final class SndSnapshotAssertions {
  private SndSnapshotAssertions() {}

  static void assertBelongingsRestored(PlayerMock player, World overworld) {
    assertThat(player.getInventory().contains(Material.DIAMOND, 5)).isTrue();
    assertThat(player.getInventory().getHelmet()).isEqualTo(ItemStack.of(Material.IRON_HELMET));
    assertThat(player.getLevel()).isEqualTo(7);
    assertThat(player.getHealth()).isEqualTo(13);
    assertThat(player.getFoodLevel()).isEqualTo(15);
    assertThat(player.getPotionEffect(PotionEffectType.SPEED)).isNotNull();
    assertThat(player.getWorld()).isEqualTo(overworld);
    assertThat(player.getLocation().getX()).isEqualTo(50.5);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
  }
}
