package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Chat's ignore lists for other modules: teleport requests, payment notices and voice chat. A
 * sender holding the staff permission is never blocked, as in chat and private messages. Safe to
 * call from any thread: off-thread callers read a cached online-staff set refreshed on the main
 * thread.
 */
public final class ChatIgnores implements IgnoreLookup, Listener {

  private final ChatService service;
  private final Server server;
  private final Set<UUID> onlineStaff = ConcurrentHashMap.newKeySet();

  public ChatIgnores(ChatService service, Server server) {
    this.service = service;
    this.server = server;
    refresh();
  }

  /** Refreshes the cached online-staff set. Main thread only. */
  public void refresh() {
    var current =
        server.getOnlinePlayers().stream()
            .filter(Speakers::isStaff)
            .map(Player::getUniqueId)
            .collect(java.util.stream.Collectors.toUnmodifiableSet());
    onlineStaff.retainAll(current);
    onlineStaff.addAll(current);
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Speakers.isStaff(player)) {
      onlineStaff.add(player.getUniqueId());
    } else {
      onlineStaff.remove(player.getUniqueId());
    }
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    onlineStaff.remove(event.getPlayer().getUniqueId());
  }

  @Override
  public boolean ignores(UUID recipient, UUID sender) {
    boolean staff;
    if (server.isPrimaryThread()) {
      var online = server.getPlayer(sender);
      staff = online != null && Speakers.isStaff(online);
    } else {
      staff = onlineStaff.contains(sender);
    }
    return service.profile(recipient).blocks(sender, staff);
  }
}
