package com.shepherdjerred.thestorm.tickets.adapter.http;

import static java.util.function.Function.identity;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.net.URI;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.JsonNode;

/** Erases one player's Support ticket data using the dedicated server reset credential. */
public final class SupportTicketResetClient implements AutoCloseable {
  private final SupportTicketTransport transport;
  private final Environment environment;
  private final TicketConfig settings;

  public SupportTicketResetClient(
      URI origin, String eraseBearer, Environment environment, TicketConfig settings) {
    this.transport = new SupportTicketTransport(origin, eraseBearer);
    this.environment = environment;
    this.settings = settings;
  }

  public CompletableFuture<Void> reset(UUID player) {
    var request =
        SupportTicketJson.JSON
            .createObjectNode()
            .put("environment", environment.id())
            .put("server", settings.serverId())
            .put("playerId", player.toString());
    return transport
        .mutate("adapters.tsmcErase", request, identity())
        .thenAccept(SupportTicketResetClient::validateReceipt);
  }

  public Environment environment() {
    return environment;
  }

  public String serverId() {
    return settings.serverId();
  }

  private static void validateReceipt(JsonNode response) {
    count(response, "erasedCases");
    count(response, "clearedClaims");
    count(response, "erasedComments");
    count(response, "updatedEvidence");
  }

  private static void count(JsonNode response, String key) {
    var value = response.path(key);
    if (!value.isIntegralNumber() || !value.canConvertToLong() || value.longValue() < 0) {
      throw new IllegalStateException("Invalid Support erasure receipt");
    }
  }

  @Override
  public void close() {
    transport.close();
  }
}
