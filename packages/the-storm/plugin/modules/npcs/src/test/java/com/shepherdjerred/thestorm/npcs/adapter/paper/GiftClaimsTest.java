package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class GiftClaimsTest {
  @AfterEach
  void stopServer() {
    MockBukkit.unmock();
  }

  @Test
  void savedPlayerDataRetainsIndependentClaimsUntilTheNextWorldDay() {
    var server = MockBukkit.mock();
    var data = server.addPlayer().getPersistentDataContainer();
    assertThat(GiftClaims.claim(data, "malachi", 4)).isTrue();
    assertThat(GiftClaims.claim(data, "nat", 4)).isTrue();

    var restored = server.addPlayer().getPersistentDataContainer();
    data.copyTo(restored, true);
    assertThat(GiftClaims.claim(restored, "malachi", 4)).isFalse();
    assertThat(GiftClaims.claim(restored, "nat", 4)).isFalse();
    assertThat(GiftClaims.claim(restored, "malachi", 5)).isTrue();
    assertThat(GiftClaims.claim(restored, "malachi", 5)).isFalse();
  }
}
