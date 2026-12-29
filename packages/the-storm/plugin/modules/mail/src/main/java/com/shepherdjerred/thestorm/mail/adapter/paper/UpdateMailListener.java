package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.updates.UpdateMailFeed;
import com.shepherdjerred.thestorm.mail.app.Letters;
import java.time.ZoneId;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Lazily delivers the current server update letter to returning players on join via {@link
 * Letters#post}. Idempotency by {@code (letterId, SERVER, recipient)} guarantees each player
 * receives a release letter at most once even if they delete it.
 */
public final class UpdateMailListener implements Listener {

  private static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");
  private static final String SERVER_SENDER_NAME = "The Storm";
  private static final Letters.Limits LIMITS = new Letters.Limits(2000, 1, 50);

  private final ModuleContext context;
  private final Letters letters;
  private final UpdateMailFeed feed;

  public UpdateMailListener(ModuleContext context, Letters letters, UpdateMailFeed feed) {
    this.context = context;
    this.letters = letters;
    this.feed = feed;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player) || !player.hasPlayedBefore()) {
      return;
    }
    var now = context.time().instant();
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
            .post(letter, LIMITS)
            .exceptionally(failure -> {
              context
                  .logger()
                  .warn(
                      "Failed to post update letter {} to {}: {}",
                      update.id(),
                      player.getName(),
                      failure.getMessage());
              return null;
            });
  }
}
