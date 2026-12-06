package com.shepherdjerred.thestorm.discord.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Calls {@code storm-brain}'s {@code POST /v1/welcome} endpoint to generate a casual welcome. */
public interface WelcomeClient {

  record Request(
      UUID playerId,
      String playerName,
      List<String> onlinePlayers,
      boolean isRejoin,
      List<String> recentWelcomes) {}

  record Response(String message, String model, long costMicros) {}

  CompletableFuture<Response> generate(Request request);
}
