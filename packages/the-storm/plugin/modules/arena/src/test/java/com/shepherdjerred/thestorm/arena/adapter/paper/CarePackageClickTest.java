package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.event.inventory.ClickType;
import org.junit.jupiter.api.Test;

final class CarePackageClickTest {

  @Test
  void shiftClicksClaimLikeAnyDeliberateClick() {
    // Annos01's recorded click was MOVE_TO_OTHER_INVENTORY, which Bukkit reports as a shift-click.
    assertThat(CarePackageListener.claims(ClickType.SHIFT_LEFT)).isTrue();
    assertThat(CarePackageListener.claims(ClickType.SHIFT_RIGHT)).isTrue();
    assertThat(CarePackageListener.claims(ClickType.LEFT)).isTrue();
    assertThat(CarePackageListener.claims(ClickType.RIGHT)).isTrue();
    assertThat(CarePackageListener.claims(ClickType.MIDDLE)).isTrue();
    assertThat(CarePackageListener.claims(ClickType.NUMBER_KEY)).isTrue();
  }

  @Test
  void dropsDoubleClicksAndCreativeClonesNeverClaim() {
    assertThat(CarePackageListener.claims(ClickType.DROP)).isFalse();
    assertThat(CarePackageListener.claims(ClickType.CONTROL_DROP)).isFalse();
    assertThat(CarePackageListener.claims(ClickType.DOUBLE_CLICK)).isFalse();
    assertThat(CarePackageListener.claims(ClickType.CREATIVE)).isFalse();
    assertThat(CarePackageListener.claims(ClickType.UNKNOWN)).isFalse();
  }
}
