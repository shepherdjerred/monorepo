package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead.GateOwner;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead.NetworkSummary;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class GateWireTest {
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);

  private final StatsService service = mock(StatsService.class);
  private final StargateStatsRead gates = mock(StargateStatsRead.class);
  private final GateWire wire = new GateWire(service);

  private static NetworkSummary central(List<GateOwner> owners) {
    return new NetworkSummary("Central", "public", null, null, owners);
  }

  private List<GateWire.Network> send(NetworkSummary network, boolean supported) {
    when(service.supports(any())).thenReturn(CompletableFuture.completedFuture(supported));
    when(gates.networks()).thenReturn(CompletableFuture.completedFuture(List.of(network)));
    return wire.toWire(wire.read(gates).join(), Map.of(), Map.of());
  }

  @Test
  void ownersWaitForStatsToTakeThemAndThenStay() {
    var network =
        central(
            List.of(
                new GateOwner(ALICE, 2, Instant.parse("2026-12-20T12:00:00Z")),
                new GateOwner(BOB, 1, null)));
    var without =
        new GateWire.Network(new GateWire.NetworkHeader("Central", "public", null, null), 3, null);
    var with =
        new GateWire.Network(
            new GateWire.NetworkHeader("Central", "public", null, null),
            3,
            List.of(
                new GateWire.Owner(ALICE.toString(), 2, "2026-12-20T12:00:00Z"),
                new GateWire.Owner(BOB.toString(), 1, null)));

    assertThat(send(network, false)).containsExactly(without);
    assertThat(send(network, true)).containsExactly(with);
    assertThat(send(network, false)).containsExactly(with);
  }

  @Test
  void tooManyOwnersAreUnknownRatherThanCutShort() {
    var crowded =
        IntStream.rangeClosed(0, GateWire.MAX_OWNERS)
            .mapToObj(owner -> new GateOwner(new UUID(0x4000L, owner), 1, null))
            .toList();

    assertThat(send(central(crowded), true))
        .containsExactly(
            new GateWire.Network(
                new GateWire.NetworkHeader("Central", "public", null, null),
                GateWire.MAX_OWNERS + 1,
                null));
  }
}
