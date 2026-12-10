package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.OffHandUse.OffHandItem;
import org.junit.jupiter.api.Test;

final class OffHandUseTest {

  @Test
  void shieldAndUsableItemsClaimEveryClickBehindAToolWithoutItsOwnUse() {
    assertThat(OffHandUse.claimsRightClick(OffHandItem.SHIELD, false, false)).isTrue();
    assertThat(OffHandUse.claimsRightClick(OffHandItem.SHIELD, false, true)).isTrue();
    assertThat(OffHandUse.claimsRightClick(OffHandItem.USABLE, false, false)).isTrue();
    assertThat(OffHandUse.claimsRightClick(OffHandItem.USABLE, false, true)).isTrue();
  }

  @Test
  void placeableBlockClaimsOnlyClicksOnABlockFace() {
    assertThat(OffHandUse.claimsRightClick(OffHandItem.PLACEABLE_BLOCK, false, true)).isTrue();
    assertThat(OffHandUse.claimsRightClick(OffHandItem.PLACEABLE_BLOCK, false, false)).isFalse();
  }

  @Test
  void inertOffHandNeverClaims() {
    assertThat(OffHandUse.claimsRightClick(OffHandItem.INERT, false, false)).isFalse();
    assertThat(OffHandUse.claimsRightClick(OffHandItem.INERT, false, true)).isFalse();
  }

  @Test
  void mainHandItemWithItsOwnUseKeepsTheClick() {
    for (var item : OffHandItem.values()) {
      assertThat(OffHandUse.claimsRightClick(item, true, false)).isFalse();
      assertThat(OffHandUse.claimsRightClick(item, true, true)).isFalse();
    }
  }
}
