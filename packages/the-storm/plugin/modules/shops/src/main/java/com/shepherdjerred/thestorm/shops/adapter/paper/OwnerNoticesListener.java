package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.shops.app.ShopStore;
import com.shepherdjerred.thestorm.shops.app.TradeNotices;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.trade.OwnerSummary;
import com.shepherdjerred.thestorm.shops.domain.trade.TradeRecord;
import java.util.List;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Tells chest shop owners about their trades: on the spot when they are online, and in one summary
 * when they next join otherwise.
 */
final class OwnerNoticesListener implements Listener {

  private final Server server;
  private final ShopStore store;
  private final Replies replies;
  private final int summaryLines;
  private final TradeNotices preferences;

  /**
   * How owners hear about trades.
   *
   * @param preferences who turned trade messages off
   * @param summaryLines the most trades one join summary lists
   */
  record Notices(TradeNotices preferences, int summaryLines) {}

  OwnerNoticesListener(Server server, ShopStore store, Replies replies, Notices notices) {
    this.server = server;
    this.store = store;
    this.replies = replies;
    this.summaryLines = notices.summaryLines();
    this.preferences = notices.preferences();
  }

  /** {@code /shop toggle}: flips trade messages for {@code owner} and tells them once saved. */
  void toggle(UUID owner) {
    replies.whenDone(
        preferences.toggle(owner),
        owner,
        on ->
            replies.tell(
                owner,
                Replies.info(
                    on
                        ? ShopsCopy.settingsTradeNoticesOn()
                        : ShopsCopy.settingsTradeNoticesOff())));
  }

  boolean tellOwnerIfOnline(UUID owner, TradeRecord trade) {
    if (!preferences.notices(owner)) {
      return true;
    }
    var player = server.getPlayer(owner);
    if (player == null) {
      return false;
    }
    player.sendMessage(Replies.info(replies.texts().ownerNotice(trade)));
    return true;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    var owner = event.getPlayer().getUniqueId();
    replies.whenDone(
        store.listUnnotified(owner),
        owner,
        pending -> {
          var player = server.getPlayer(owner);
          if (player == null || !player.isOnline()) {
            return;
          }
          if (!preferences.notices(owner)) {
            List<Long> ids = pending.stream().map(ShopStore.PendingTrade::id).toList();
            replies.noticeAcknowledgement(store.markNotified(owner, ids), owner);
            return;
          }
          var summary =
              OwnerSummary.of(
                  pending.stream().map(ShopStore.PendingTrade::trade).toList(), summaryLines);
          if (!summary.isEmpty()) {
            replies
                .texts()
                .summary(summary)
                .forEach(line -> player.sendMessage(Replies.info(line)));
            List<Long> ids = pending.stream().map(ShopStore.PendingTrade::id).toList();
            replies.noticeAcknowledgement(store.markNotified(owner, ids), owner);
          }
        });
  }
}
