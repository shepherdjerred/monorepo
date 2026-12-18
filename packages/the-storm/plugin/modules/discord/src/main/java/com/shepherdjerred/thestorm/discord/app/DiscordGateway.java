package com.shepherdjerred.thestorm.discord.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Posts to the bridged Discord channel. Thread-safe and non-blocking. */
public interface DiscordGateway {

  /**
   * Posts {@code text} (Discord markdown, already escaped) to the channel with every mention
   * disabled. Dropped with a log line while the bot is not connected.
   */
  void post(String text);

  /**
   * Posts {@code text} like {@link #post} and retains the Discord message id briefly so {@link
   * #retract} can delete it even if retraction arrives before Discord acknowledges the send.
   */
  default void postTracked(UUID submissionId, String text) {
    post(text);
  }

  /** Deletes a recently posted message tracked under {@code submissionId}, if present. */
  default void retract(UUID submissionId) {}

  /**
   * Posts {@code text} like {@link #post}, but lets it notify the listed roles and nobody else.
   *
   * @param roles Discord role ids the text mentions
   */
  void ping(String text, List<String> roles);

  /** Sets the bot's custom status. Ignored while the bot is not connected. */
  void presence(String text);

  /**
   * Sends {@code text} to {@code discordUser} by direct message, with mentions disabled and
   * notifications suppressed. Dropped with a log line when they do not accept DMs from the bot or
   * it is not connected.
   */
  void dm(long discordUser, String text);

  /**
   * Sends {@code text} to {@code discordUser} by direct message with push/desktop notifications
   * enabled (mentions still disabled).
   */
  default void dmNotify(long discordUser, String text) {
    dm(discordUser, text);
  }

  /**
   * Sends {@code text} like {@link #dmNotify}, for a caller that must know whether it arrived:
   * completes once Discord accepts the message, and exceptionally when the bot is not connected or
   * Discord refuses it.
   */
  CompletableFuture<Void> dmNotifyConfirmed(long discordUser, String text);

  /** Adds a unicode emoji reaction to a Discord message (best-effort confirmation). */
  default void react(long channelId, long messageId, String unicodeEmoji) {}
}
