package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.settings.SettingsWebPage;
import com.shepherdjerred.thestorm.messages.adapter.http.ForumClient.Announcement;
import com.shepherdjerred.thestorm.messages.config.ClientLinkUrls;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.connection.PlayerConfigurationConnection;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.ServerLinks;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerLinksSendEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Typed links and the player's own web links, applied to an individual link packet. */
final class ClientServerLinks implements Listener {

  private record LinkState(
      boolean enabled, Optional<SettingsWebPage> settings, Optional<Announcement> announcement) {}

  private final ManagedGameplay gameplay;
  private final Services services;
  private final Supplier<Optional<Announcement>> currentAnnouncement;
  private final Map<UUID, LinkState> sentInGame = new HashMap<>();

  ClientServerLinks(
      ManagedGameplay gameplay,
      Services services,
      Supplier<Optional<Announcement>> currentAnnouncement) {
    this.gameplay = gameplay;
    this.services = services;
    this.currentAnnouncement = currentAnnouncement;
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
      add(event.getLinks(), name, state(true));
    }
  }

  /** Refreshes the player's links when the settings destination or announcement changes. */
  void refresh(Player player, boolean enabled) {
    var state = state(enabled);
    var previous = sentInGame.put(player.getUniqueId(), state);
    if (state.equals(previous)) {
      return;
    }
    var links = player.getServer().getServerLinks().copy();
    if (enabled) {
      add(links, player.getName(), state);
    }
    player.sendLinks(links);
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    sentInGame.remove(event.getPlayer().getUniqueId());
  }

  private LinkState state(boolean enabled) {
    if (!enabled) return new LinkState(false, Optional.empty(), Optional.empty());
    var settings = services.find(SettingsWebPage.class).filter(SettingsWebPage::available);
    return new LinkState(true, settings, currentAnnouncement.get());
  }

  private static void add(ServerLinks links, String name, LinkState state) {
    links.setLink(ServerLinks.Type.REPORT_BUG, ClientLinkUrls.REPORT_BUG);
    links.setLink(ServerLinks.Type.SUPPORT, ClientLinkUrls.SUPPORT);
    links.setLink(ServerLinks.Type.COMMUNITY_GUIDELINES, ClientLinkUrls.GUIDELINES);
    if (state.announcement().isPresent()) {
      links.setLink(
          ServerLinks.Type.ANNOUNCEMENTS, state.announcement().orElseThrow().destination());
    } else {
      links.setLink(ServerLinks.Type.ANNOUNCEMENTS, ClientLinkUrls.ANNOUNCEMENTS);
    }
    links.setLink(ServerLinks.Type.FEEDBACK, ClientLinkUrls.FEEDBACK);
    links.setLink(ServerLinks.Type.STATUS, ClientLinkUrls.STATUS);
    links.addLink(Component.text(MessagesCopy.clientMyStats()), ClientLinkUrls.stats(name));
    links.addLink(Component.text(MessagesCopy.clientMeOnMap()), ClientLinkUrls.liveMap(name));
    state
        .settings()
        .ifPresent(page ->
            links.addLink(Component.text(MessagesCopy.clientWebSettings()), page.destination()));
  }
}
