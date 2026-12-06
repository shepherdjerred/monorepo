package com.shepherdjerred.thestorm.chat.app;

import java.util.Set;
import java.util.function.Consumer;

/** Relayed chat, for bridges such as Discord and moderation watchers. */
public interface GlobalChat {

  /**
   * Delivers every Global line to {@code listener}: player messages and relayed ones (check {@link
   * ChatLine#author()} to skip your own). The listener runs on whichever thread sent the line,
   * often Paper's async chat thread, so it must be thread-safe, must not block and must not touch
   * the Bukkit API.
   */
  Subscription subscribe(Consumer<ChatLine> listener);

  /**
   * Delivers every non-emote player line in {@code channels} to {@code listener}, plus relayed
   * external lines when {@link ChatChannel#GLOBAL} is included. Threading rules match {@link
   * #subscribe(Consumer)}.
   */
  default Subscription subscribe(Set<ChatChannel> channels, Consumer<ChatLine> listener) {
    var allowed = Set.copyOf(channels);
    return subscribe(line -> {
      if (allowed.contains(line.channel())) {
        listener.accept(line);
      }
    });
  }

  /**
   * Shows a message from outside the game in Global, rendered with the configured external format.
   * Every value is untrusted: it is cleaned and escaped here. Must be called on the main thread.
   *
   * @param source a short label for the bridge, such as {@code D}
   * @param author the outside author's name
   * @param text the message; must not be blank once cleaned
   */
  void broadcastExternal(String source, String author, String text);

  /**
   * Shows a message in Global rendered identically to an online player typing in game, and
   * publishes it to listeners as a pre-screened {@link ChatAuthor.InGame} line. Must be called on
   * the main thread.
   *
   * @param playerId the player's UUID
   * @param playerName the player's Minecraft username
   * @param text the message; must not be blank once cleaned
   */
  default void broadcastAsPlayer(java.util.UUID playerId, String playerName, String text) {
    broadcastExternal("P", playerName, text);
  }
}
