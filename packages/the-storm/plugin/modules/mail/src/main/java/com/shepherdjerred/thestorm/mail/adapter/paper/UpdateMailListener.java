package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.updates.UpdateMailFeed;
import com.shepherdjerred.thestorm.mail.app.Letters;
import java.time.InstantSource;
import java.time.ZoneId;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Lazily delivers the current server update letter to returning players on join via {@link
 * Letters.UpdatePosts#postUpdate}. Idempotency by announcement and recipient means a player
 * receives a release letter at most once even if they delete it.
 */
public final class UpdateMailListener implements Listener {

  private static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");
  private static final String SERVER_SENDER_NAME = "The Storm";
  private static final Letters.Limits LIMITS = new Letters.Limits(2000, 1, 50);

  private final InstantSource time;
  private final ComponentLogger logger;
  private final Letters.UpdatePosts letters;
  private final UpdateMailFeed feed;

  public UpdateMailListener(
      InstantSource time,
      ComponentLogger logger,
      Letters.UpdatePosts letters,
      UpdateMailFeed feed) {
    this.time = time;
    this.logger = logger;
    this.letters = letters;
    this.feed = feed;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player) || !player.hasPlayedBefore()) {
      return;
    }
    var now = time.instant();
    var today = now.atZone(PACIFIC).toLocalDate();
    var active = feed.activeMail(today);
    if (active.isEmpty()) {
      return;
    }
    var update = active.orElseThrow();
    var letter =
        new Letters.Letter(
            update.id(),
            Letters.SERVER,
            SERVER_SENDER_NAME,
            player.getUniqueId(),
            update.body(),
            now,
            false);
    var _ =
        letters
            .postUpdate(letter, LIMITS)
            .exceptionally(failure -> {
              logger.warn(
                  "Failed to post update letter {} to {}: {}",
                  update.id(),
                  player.getName(),
                  failure.getMessage());
              return null;
            });
  }
}
