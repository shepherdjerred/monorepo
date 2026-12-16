package com.shepherdjerred.thestorm.messages.app;

import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;

/**
 * Server-wide minigame announcements, such as a lobby opening or a match result, with buttons that
 * let other players join or watch. Every announcement goes out in the house style under the {@code
 * Games} label to online players who have not muted the games channel ({@code /toggle-games}) and
 * whom {@code eligible} allows. Each {@code (game, kind)} pair is announced at most once a minute;
 * calls inside that window are dropped. The whole feature follows the {@code
 * the-storm-game-announcements-enabled} flag.
 *
 * <p>Call from the main thread. Eligibility may complete on any thread; the message is delivered on
 * the main thread once every check has answered.
 */
public interface GameAnnouncements {

  /**
   * Announces {@code message} for {@code game}.
   *
   * @param game the game, such as {@code rwf} or {@code arena:colosseum}; the cadence key with
   *     {@code kind}
   * @param kind what happened
   * @param message the text after the {@code [Games]:} label, usually ending in a {@link #button}
   * @param eligible who may hear it; a failed check counts as no
   */
  void announce(String game, Kind kind, Component message, Eligibility eligible);

  /** A clickable {@code [label]} that runs {@code command}, such as {@code /snd join}. */
  static Component button(String label, String command) {
    if (!command.startsWith("/")) {
      throw new IllegalArgumentException("button commands start with '/': " + command);
    }
    return Component.text(MessagesCopy.gameAnnouncementsButtonLabel(label), NamedTextColor.GREEN)
        .clickEvent(ClickEvent.runCommand(command))
        .hoverEvent(
            HoverEvent.showText(
                Component.text(MessagesCopy.gameAnnouncementsButtonHover(command))));
  }

  /** {@code text · [label]}, the usual announcement: what happened, then what to do about it. */
  static Component line(String text, String label, String command) {
    return Component.text(MessagesCopy.gameAnnouncementsLinePrefix(text))
        .append(button(label, command));
  }

  /** What an announcement is about. */
  enum Kind {
    /** Someone opened a lobby others can join. */
    LOBBY_OPENED,
    /** A game went live. */
    STARTED,
    /** A running game reached a point worth sharing. */
    MILESTONE,
    /** A game ended. */
    FINISHED
  }

  /** Whether a player may hear an announcement, such as a game's join rollout. */
  @FunctionalInterface
  interface Eligibility {

    CompletableFuture<Boolean> allows(UUID player);

    /** Everyone online may hear it. */
    static Eligibility everyone() {
      return _ -> CompletableFuture.completedFuture(true);
    }
  }
}
