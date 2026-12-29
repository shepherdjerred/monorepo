package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerJoinAnnouncementEvent;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.friends.app.FriendBook;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Tells a joining player about friend requests waiting for them, and tells friends when a player
 * comes online or leaves. Online notices follow the server's own join announcement: a player whose
 * announcement staff visibility is still resolving is announced only by {@link
 * PlayerJoinAnnouncementEvent}, and only when it resolves visible; hidden players are never
 * announced, and every recipient must be able to see the player. Recipients who turned notices off
 * hear nothing.
 */
public final class FriendNotices implements Listener {

  private final FriendBook book;
  private final Server server;
  private final com.shepherdjerred.thestorm.core.module.Services services;

  public FriendNotices(
      FriendBook book, Server server, com.shepherdjerred.thestorm.core.module.Services services) {
    this.book = book;
    this.server = server;
    this.services = services;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    book.rememberName(player.getUniqueId(), player.getName());
    if (services.find(com.shepherdjerred.thestorm.core.players.Recap.class).isEmpty()) {
      showWaitingRequests(player);
    }
    if (PlayerVisibility.joinAnnouncementPending(player) || PlayerVisibility.hidden(player)) {
      return;
    }
    tellFriends(player, FriendsCopy::presenceOnline);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoinAnnouncementResolved(PlayerJoinAnnouncementEvent event) {
    var player = event.player();
    if (!event.visible() || PlayerVisibility.hidden(player)) {
      return;
    }
    tellFriends(player, FriendsCopy::presenceOnline);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)
        || PlayerVisibility.joinAnnouncementPending(player)
        || PlayerVisibility.hidden(player)) {
      return;
    }
    tellFriends(player, FriendsCopy::presenceOffline);
  }

  private void showWaitingRequests(Player player) {
    var waiting = book.incomingRequests(player.getUniqueId());
    if (waiting.isEmpty()) {
      return;
    }
    FriendText.info(
        player,
        waiting.size() == 1 ? FriendsCopy.loginOne() : FriendsCopy.loginMany(waiting.size()));
    for (var request : waiting) {
      var name = FriendText.name(book, request.sender());
      player.sendMessage(
          Component.text(FriendsCopy.requestsIncomingLine(name)).append(FriendText.answers(name)));
    }
  }

  private void tellFriends(Player player, Function<String, String> message) {
    var text = FriendText.info(message.apply(player.getName()));
    for (var friend : book.friendsOf(player.getUniqueId())) {
      var recipient = server.getPlayer(friend);
      if (recipient == null
          || recipient.equals(player)
          || !book.settings(friend).notifyOnline()
          || !PlayerVisibility.visibleTo(recipient, player)) {
        continue;
      }
      recipient.sendMessage(text);
    }
  }
}
