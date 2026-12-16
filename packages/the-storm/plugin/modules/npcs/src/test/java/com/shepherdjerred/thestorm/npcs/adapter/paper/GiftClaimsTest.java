package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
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
    var deliveries = new ArrayList<String>();
    Runnable bread = () -> deliveries.add("bread");
    Runnable cider = () -> deliveries.add("cider");
    assertThat(GiftClaims.deliverOnce(data, "malachi", 4, bread)).isTrue();
    assertThat(GiftClaims.deliverOnce(data, "nat", 4, cider)).isTrue();

    var restored = server.addPlayer().getPersistentDataContainer();
    data.copyTo(restored, true);
    assertThat(GiftClaims.deliverOnce(restored, "malachi", 4, bread)).isFalse();
    assertThat(GiftClaims.deliverOnce(restored, "nat", 4, cider)).isFalse();
    assertThat(GiftClaims.deliverOnce(restored, "malachi", 5, bread)).isTrue();
    assertThat(GiftClaims.deliverOnce(restored, "malachi", 5, bread)).isFalse();
    assertThat(deliveries).isEqualTo(List.of("bread", "cider", "bread"));
  }

  @Test
  void aFailedDeliveryLeavesTheClaimAvailable() {
    var data = MockBukkit.mock().addPlayer().getPersistentDataContainer();
    var deliveries = new ArrayList<String>();
    Runnable failed =
        () -> {
          throw new IllegalStateException("world is unloading");
        };

    assertThatThrownBy(() -> GiftClaims.deliverOnce(data, "malachi", 4, failed))
        .isInstanceOf(IllegalStateException.class);
    assertThat(GiftClaims.deliverOnce(data, "malachi", 4, () -> deliveries.add("bread"))).isTrue();
    assertThat(deliveries).containsExactly("bread");
  }
}
