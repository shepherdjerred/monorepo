package com.shepherdjerred.thestorm.stats.adapter.http;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.stats.adapter.network.LiveMapPresence;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class LiveMapPresenceTest {

  private static final String SHARED_VECTOR_SECRET = "test-secret";
  private static final String SHARED_VECTOR_DATE = "2026-12-05";
  private static final String SHARED_VECTOR_IP = "203.0.113.42";
  private static final String SHARED_VECTOR_HEX =
      "a8695b51a63203d102f0fbd8923fb9bc668b204263076da2f7fc199c0c447870";

  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Test
  void hashIpMatchesExactTypeScriptHmacSha256Vector() {
    var digest = LiveMapPresence.hashIp(SHARED_VECTOR_SECRET, SHARED_VECTOR_IP, SHARED_VECTOR_DATE);
    assertThat(digest).isEqualTo(SHARED_VECTOR_HEX);
    assertThat(
            LiveMapPresence.hashIp(
                SHARED_VECTOR_SECRET, SHARED_VECTOR_IP, LocalDate.of(2026, 12, 5)))
        .isEqualTo(SHARED_VECTOR_HEX);
    assertThat(LiveMapPresence.hashIp(SHARED_VECTOR_SECRET, SHARED_VECTOR_IP, "2026-12-06"))
        .isNotEqualTo(SHARED_VECTOR_HEX);
  }

  @Test
  void canonicalPublicIpAcceptsPublicAddressesAndRejectsPrivateLoopbackCgnatAndUla() {
    assertThat(LiveMapPresence.canonicalPublicIp("203.0.113.42")).contains("203.0.113.42");
    assertThat(LiveMapPresence.canonicalPublicIp("8.8.8.8")).contains("8.8.8.8");
    assertThat(LiveMapPresence.canonicalPublicIp("::ffff:203.0.113.42")).contains("203.0.113.42");
    assertThat(LiveMapPresence.canonicalPublicIp("2606:4700:4700:0000:0000:0000:0000:1111"))
        .contains("2606:4700:4700::1111");
    assertThat(LiveMapPresence.canonicalPublicIp("2001:0DB8:0:0:0:0:0:0001"))
        .contains("2001:db8::1");

    for (var rejected :
        List.of(
            "",
            "example.com",
            "203.0.113.042",
            "0.0.0.0",
            "0.12.34.56",
            "10.0.0.1",
            "100.64.0.1",
            "100.96.247.28",
            "100.127.255.254",
            "127.0.0.1",
            "169.254.1.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "224.0.0.1",
            "::",
            "::1",
            "fe80::1",
            "fec0::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:100.64.0.1")) {
      assertThat(LiveMapPresence.canonicalPublicIp(rejected))
          .as("expected non-public address rejected: %s", rejected)
          .isEmpty();
    }
  }

  @Test
  void snapshotFiltersPrivateIpsNpcsQuittingPlayersAndPlayersWhoHide() {
    var aliceUuid = UUID.fromString("11111111-1111-4000-8000-000000000001");
    var quittingUuid = UUID.fromString("22222222-2222-4000-8000-000000000002");
    var privateUuid = UUID.fromString("33333333-3333-4000-8000-000000000003");
    var npcUuid = UUID.fromString("44444444-4444-4000-8000-000000000004");
    var hiddenUuid = UUID.fromString("55555555-5555-4000-8000-000000000005");

    var alice = mockPlayer(aliceUuid, "Alice", SHARED_VECTOR_IP, false);
    var quitting = mockPlayer(quittingUuid, "Bob", "198.51.100.7", false);
    var privatePeer = mockPlayer(privateUuid, "TailnetUser", "100.96.247.28", false);
    var npc = mockPlayer(npcUuid, "RowanNpc", SHARED_VECTOR_IP, true);
    var hidden = mockPlayer(hiddenUuid, "Hidden", SHARED_VECTOR_IP, false);

    var payload =
        LiveMapPresence.snapshot(
            List.of(alice, quitting, privatePeer, npc, hidden),
            SHARED_VECTOR_SECRET,
            Instant.parse("2026-12-05T18:30:00Z"),
            player -> !player.equals(quittingUuid) && !player.equals(hiddenUuid));

    assertThat(payload.players())
        .containsExactly(
            new LiveMapPresence.Entry(aliceUuid.toString(), "Alice", SHARED_VECTOR_HEX));
  }

  @Test
  void publisherSendsAuthenticatedPutJsonAndSwallowsFailuresCleanly() throws Exception {
    var methods = new CopyOnWriteArrayList<String>();
    var authHeaders = new CopyOnWriteArrayList<String>();
    var bodies = new CopyOnWriteArrayList<JsonNode>();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/api/v1/livemap-presence",
        exchange -> {
          methods.add(exchange.getRequestMethod());
          authHeaders.add(exchange.getRequestHeaders().getFirst("Authorization"));
          var raw = exchange.getRequestBody().readAllBytes();
          bodies.add(JSON.readTree(new String(raw, StandardCharsets.UTF_8)));
          var reply = "{\"ok\":true,\"count\":1}".getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(200, reply.length);
          exchange.getResponseBody().write(reply);
          exchange.close();
        });
    server.start();

    var endpoint =
        new StatsEndpoint(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/api/v1/ingest"),
            SHARED_VECTOR_SECRET);

    try (var publisher = new HttpLiveMapPresencePublisher(endpoint, health())) {
      assertThat(publisher.presenceUri().getPath()).isEqualTo("/api/v1/livemap-presence");
      var payload =
          new LiveMapPresence.Payload(
              List.of(
                  new LiveMapPresence.Entry(
                      "11111111-1111-4000-8000-000000000001", "Alice", SHARED_VECTOR_HEX)));
      publisher.publish(payload).get(5, TimeUnit.SECONDS);

      assertThat(methods).containsExactly("PUT");
      assertThat(authHeaders).containsExactly("Bearer " + SHARED_VECTOR_SECRET);
      assertThat(bodies).hasSize(1);
      var sent = bodies.getFirst();
      assertThat(sent.required("players").size()).isEqualTo(1);
      var entry = sent.required("players").get(0);
      assertThat(entry.required("uuid").asString())
          .isEqualTo("11111111-1111-4000-8000-000000000001");
      assertThat(entry.required("name").asString()).isEqualTo("Alice");
      assertThat(entry.required("ipHash").asString()).isEqualTo(SHARED_VECTOR_HEX);
    } finally {
      server.stop(0);
    }

    // Stopped server -> publish completes normally without throwing!
    try (var publisher = new HttpLiveMapPresencePublisher(endpoint, health())) {
      publisher.publish(new LiveMapPresence.Payload(List.of())).get(5, TimeUnit.SECONDS);
    }
  }

  private static DependencyHealth health() {
    return new DependencyHealth(
        new GameMetrics(),
        DependencyHealth.Dependency.LIVE_MAP_PRESENCE,
        DependencyHealth.Tolerance.TRANSIENT,
        new DependencyHealth.Reporter(
            () -> java.time.Instant.EPOCH, LoggerFactory.getLogger(LiveMapPresenceTest.class)));
  }

  private static Player mockPlayer(UUID uuid, String name, String ipLiteral, boolean npc) {
    var player = mock(Player.class);
    when(player.getUniqueId()).thenReturn(uuid);
    when(player.getName()).thenReturn(name);
    when(player.hasMetadata("NPC")).thenReturn(npc);
    when(player.getAddress())
        .thenReturn(new InetSocketAddress(InetAddress.ofLiteral(ipLiteral), 25565));
    return player;
  }
}
