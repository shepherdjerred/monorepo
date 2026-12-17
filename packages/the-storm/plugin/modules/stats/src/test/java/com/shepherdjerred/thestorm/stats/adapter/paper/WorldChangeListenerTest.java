package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.world.NetherOrigins;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.core.world.TravelRoute;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;

/** A world change is recorded with its cause, declared route, saved origin and verdict. */
final class WorldChangeListenerTest {

  private static final Instant AT = Instant.parse("2026-12-16T18:00:00Z");
  private static final UUID EVENT = UUID.fromString("11111111-2222-4333-8444-555555555555");

  private ServerMock server;
  private StatsService service;
  private ProductAnalytics analytics;
  private GameMetrics metrics;
  private TravelIntents intents;
  private WorldChangeListener listener;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    for (var name : new String[] {"world", "frontier", "world_nether"}) {
      server.addSimpleWorld(name);
    }
    service = mock(StatsService.class);
    when(service.currentTime()).thenReturn(AT);
    when(service.nextId()).thenReturn(EVENT);
    analytics = mock(ProductAnalytics.class);
    metrics = new GameMetrics();
    intents = new TravelIntents(() -> AT);
    listener =
        new WorldChangeListener(
            new WorldChangeListener.Sinks(
                service,
                analytics,
                metrics,
                intents,
                LoggerFactory.getLogger(WorldChangeListenerTest.class)));
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void aDeclaredStargateTripIsExpected() {
    var player = server.addPlayer("Alice");
    intents.mark(player.getUniqueId(), TravelRoute.STARGATE);

    var event = move(player, "world", "frontier", PlayerTeleportEvent.TeleportCause.PLUGIN);

    assertThat(event.route()).isEqualTo("stargate");
    assertThat(event.cause()).isEqualTo("plugin");
    assertThat(event.unexpected()).isFalse();
    assertThat(event.anomaly()).isNull();
    assertThat(metrics.counters().getFirst().values())
        .containsEntry(List.of("world", "frontier", "plugin", "stargate", "false"), 1L);
    verify(analytics)
        .game(
            eq(player.getUniqueId()),
            eq(ProductAnalytics.GameEvent.WORLD_CHANGED),
            eq(
                Map.of(
                    "from", "world",
                    "to", "frontier",
                    "cause", "plugin",
                    "route", "stargate",
                    "unexpected", false,
                    "anomaly", "none")));
  }

  @Test
  void anUndeclaredPluginMoveIntoTheOldWorldIsUnexpected() {
    var player = server.addPlayer("Bob");

    var event = move(player, "frontier", "world", PlayerTeleportEvent.TeleportCause.PLUGIN);

    assertThat(event.route()).isNull();
    assertThat(event.unexpected()).isTrue();
    assertThat(event.anomaly()).isEqualTo("unsanctioned_entry");
  }

  @Test
  void aNetherPortalToAnotherOverworldThanTheSavedOriginIsAMismatch() {
    var player = server.addPlayer("Carol");
    player
        .getPersistentDataContainer()
        .set(NetherOrigins.KEY, PersistentDataType.STRING, "frontier");

    var event =
        move(player, "world_nether", "world", PlayerTeleportEvent.TeleportCause.NETHER_PORTAL);

    assertThat(event.netherOrigin()).isEqualTo("frontier");
    assertThat(event.anomaly()).isEqualTo("nether_origin_mismatch");
  }

  @Test
  void everyPaperCauseHasAWireCause() {
    for (var cause : PlayerTeleportEvent.TeleportCause.values()) {
      assertThat(WorldChangeListener.cause(cause).wire()).isNotBlank();
    }
  }

  private StatsWire.WorldChangeEvent move(
      PlayerMock player, String from, String to, PlayerTeleportEvent.TeleportCause cause) {
    var origin = new Location(server.getWorld(from), 1, 64, 1);
    var destination = new Location(server.getWorld(to), 2, 64, 2);
    player.teleport(origin);
    listener.onTeleport(new PlayerTeleportEvent(player, origin, destination, cause));
    player.teleport(destination);
    listener.onChangedWorld(new PlayerChangedWorldEvent(player, origin.getWorld()));
    var captor = ArgumentCaptor.forClass(StatsWire.IngestEvent.class);
    verify(service).recordEvent(eq(EVENT), eq(AT), captor.capture());
    return (StatsWire.WorldChangeEvent) captor.getValue();
  }
}
