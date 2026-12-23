package com.shepherdjerred.thestorm.discord.app;

import java.io.IOException;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;

/** Calls {@code storm-brain}'s {@code POST /v1/welcome} endpoint to generate a casual welcome. */
public interface WelcomeClient {

  record Request(
      UUID playerId,
      String playerName,
      List<String> onlinePlayers,
      boolean isRejoin,
      List<String> recentWelcomes) {}

  record Response(String message, String model, long costMicros) {}

  /** Expected upstream HTTP transport or non-2xx failure from {@code storm-brain}. */
  final class UpstreamException extends RuntimeException {
    @java.io.Serial private static final long serialVersionUID = 1L;
    private final int statusCode;

    public UpstreamException(String message, Throwable cause) {
      super(message, cause);
      this.statusCode = 0;
    }

    public UpstreamException(int statusCode, String message) {
      super(message);
      this.statusCode = statusCode;
    }

    public int statusCode() {
      return statusCode;
    }

    public static Throwable unwrap(Throwable failure) {
      var current = failure;
      while (current instanceof CompletionException && current.getCause() != null) {
        current = current.getCause();
      }
      return current;
    }

    public static boolean isExpectedUpstream(Throwable failure) {
      Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
      for (var current = unwrap(failure);
          current != null && seen.add(current);
          current = current.getCause()) {
        if (current instanceof UpstreamException
            || current instanceof IOException
            || current instanceof TimeoutException) {
          return true;
        }
      }
      return false;
    }

    public static String describe(Throwable failure) {
      var cause = unwrap(failure);
      var inner =
          cause instanceof UpstreamException && cause.getCause() != null ? cause.getCause() : cause;
      var message = inner.getMessage();
      return message == null || message.isBlank()
          ? inner.getClass().getSimpleName()
          : inner.getClass().getSimpleName() + ": " + message;
    }

    public static void logFailure(Logger logger, String playerName, Throwable failure) {
      if (isExpectedUpstream(failure)) {
        logger.warn(
            "Generating LLM welcome failed due to upstream error for {} ({})",
            playerName,
            describe(failure));
      } else {
        logger.error("Generating LLM welcome failed for {}", playerName, unwrap(failure));
      }
    }
  }

  CompletableFuture<Response> generate(Request request);
}
