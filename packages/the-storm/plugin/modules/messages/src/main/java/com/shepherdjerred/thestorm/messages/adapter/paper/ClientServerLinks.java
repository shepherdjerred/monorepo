package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.messages.config.ClientLinkUrls;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.connection.PlayerConfigurationConnection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.ServerLinks;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerLinksSendEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Typed links and the player's own web links, applied to an individual link packet. */
final class ClientServerLinks implements Listener {

  private final ManagedGameplay gameplay;
  private final Map<UUID, Boolean> sentInGame = new HashMap<>();

  ClientServerLinks(ManagedGameplay gameplay) {
    this.gameplay = gameplay;
  }

  @EventHandler
  void onLinks(PlayerLinksSendEvent event) {
    if (!(event.getConnection() instanceof PlayerConfigurationConnection connection)) {
      return;
    }
    var profile = connection.getProfile();
    var id = profile.getId();
    var name = profile.getName();
    if (id != null && name != null && gameplay.clientSurfacesEnabled(id)) {
      add(event.getLinks(), name);
    }
  }

  /** Sends the current flag's link list back to the client only when that decision changes. */
  void refresh(Player player, boolean enabled) {
    var previous = sentInGame.put(player.getUniqueId(), enabled);
    if (Boolean.valueOf(enabled).equals(previous)) {
      return;
    }
    var links = player.getServer().getServerLinks().copy();
    if (enabled) {
      add(links, player.getName());
    }
    player.sendLinks(links);
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    sentInGame.remove(event.getPlayer().getUniqueId());
  }

  static void add(ServerLinks links, String name) {
    links.setLink(ServerLinks.Type.REPORT_BUG, ClientLinkUrls.REPORT_BUG);
    links.setLink(ServerLinks.Type.SUPPORT, ClientLinkUrls.SUPPORT);
    links.setLink(ServerLinks.Type.COMMUNITY_GUIDELINES, ClientLinkUrls.GUIDELINES);
    links.setLink(ServerLinks.Type.ANNOUNCEMENTS, ClientLinkUrls.ANNOUNCEMENTS);
    links.setLink(ServerLinks.Type.FEEDBACK, ClientLinkUrls.FEEDBACK);
    links.setLink(ServerLinks.Type.STATUS, ClientLinkUrls.STATUS);
    links.addLink(Component.text(MessagesCopy.clientMyStats()), ClientLinkUrls.stats(name));
    links.addLink(Component.text(MessagesCopy.clientMeOnMap()), ClientLinkUrls.liveMap(name));
  }
}
