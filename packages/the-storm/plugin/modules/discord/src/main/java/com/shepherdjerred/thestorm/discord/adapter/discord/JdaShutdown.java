package com.shepherdjerred.thestorm.discord.adapter.discord;

import java.time.Duration;
import net.dv8tion.jda.api.JDA;
import org.slf4j.Logger;

/** Bounds the waits for JDA work while Paper is disabling the plugin. */
final class JdaShutdown {
  private static final Duration CLOSE_WAIT = Duration.ofSeconds(2);
  private static final Duration LOGIN_CLOSE_WAIT = Duration.ofSeconds(8);

  private JdaShutdown() {}

  static void disconnect(JDA client, Logger logger) {
    client.shutdown();
    try {
      if (!client.awaitShutdown(CLOSE_WAIT)) {
        client.shutdownNow();
        if (!client.awaitShutdown(CLOSE_WAIT)) {
          logger.warn("Discord did not finish shutting down after pending requests were cancelled");
        }
      }
    } catch (InterruptedException e) {
      client.shutdownNow();
      Thread.currentThread().interrupt();
    }
  }

  static void awaitLoginClose(Thread starting, Logger logger) {
    try {
      if (!starting.join(LOGIN_CLOSE_WAIT)) {
        logger.warn("Discord login was still winding down during plugin shutdown");
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }
}
