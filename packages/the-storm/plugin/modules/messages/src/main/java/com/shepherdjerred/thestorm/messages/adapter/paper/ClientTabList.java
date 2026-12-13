package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.players.TabTitle;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.status.ActiveSeasons;
import com.shepherdjerred.thestorm.core.towns.NamedTown;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Refreshes live player rows and frames. PacketEvents owns the separate host row. */
public final class ClientTabList implements Listener {

  private static final Duration PERIOD = Duration.ofSeconds(2);
  private static final Comparator<Row> ORDER =
      Comparator.comparing((Row row) -> row.town().isEmpty())
          .thenComparing(Row::town, String.CASE_INSENSITIVE_ORDER)
          .thenComparing(Row::plainName, String.CASE_INSENSITIVE_ORDER)
          .thenComparing(row -> row.player().getName());

  private record Frame(Component header, Component footer) {}

  private record Row(Player player, String town, Component prefix, Component name) {
    String plainName() {
      return PlainTextComponentSerializer.plainText().serialize(name);
    }

    Component display() {
      var group =
          town.isEmpty()
              ? Component.empty()
              : Component.text(MessagesCopy.clientTownPrefix(town), NamedTextColor.GRAY);
      return prefix.append(group).append(name);
    }
  }

  private final ModuleContext context;
  private final ManagedGameplay gameplay;
  private final Frame base;
  private final ClientServerLinks links;
  private final Set<UUID> decorated = new HashSet<>();

  private ClientTabList(
      ModuleContext context, ManagedGameplay gameplay, Frame base, Optional<ForumPaper> forum) {
    this.context = context;
    this.gameplay = gameplay;
    this.base = base;
    this.links =
        new ClientServerLinks(
            gameplay, context.services(), () -> forum.flatMap(ForumPaper::announcement));
  }

  public static Cancellable start(
      ModuleContext context, Component header, Component footer, Optional<ForumPaper> forum) {
    var gameplay = context.services().require(ManagedGameplay.class);
    var tabs = new ClientTabList(context, gameplay, new Frame(header, footer), forum);
    var plugin = context.plugin();
    var manager = plugin.getServer().getPluginManager();
    manager.registerEvents(tabs, plugin);
    manager.registerEvents(tabs.links, plugin);
    return context.scheduler().repeatOnMainThread(PERIOD, PERIOD, tabs::refresh);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    context.scheduler().runOnMainThread(this::refresh);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    decorated.remove(event.getPlayer().getUniqueId());
    context.scheduler().runOnMainThread(this::refresh);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    refresh();
  }

  private void refresh() {
    var server = context.plugin().getServer();
    var players = server.getOnlinePlayers().stream().filter(Humans::isHuman).toList();
    var seasons =
        context.services().find(ActiveSeasons.class).map(ActiveSeasons::names).orElseGet(List::of);
    var rows = new ArrayList<Row>();
    for (var player : players) {
      var id = player.getUniqueId();
      var enabled = gameplay.clientSurfacesEnabled(id);
      links.refresh(player, enabled);
      if (enabled) {
        decorated.add(id);
        rows.add(row(player));
        showFrame(player, frame(player, players, seasons));
      } else if (decorated.remove(id)) {
        player.playerListName(player.displayName());
        player.setPlayerListOrder(0);
        showFrame(player, base);
      }
    }
    rows.sort(ORDER);
    for (var index = 0; index < rows.size(); index++) {
      showRow(rows.get(index), rows.size() - index);
    }
  }

  private Row row(Player player) {
    var id = player.getUniqueId();
    var group =
        context
            .services()
            .find(TownDirectory.class)
            .flatMap(towns -> towns.membership(id))
            .map(NamedTown::name)
            .orElse("");
    var prefix =
        context
            .services()
            .find(TabTitle.class)
            .map(titles -> titles.prefix(id))
            .filter(text -> !text.isEmpty())
            .map(text -> MiniText.parse(text, "equipped title").append(Component.space()))
            .orElseGet(Component::empty);
    return new Row(player, group, prefix, player.displayName());
  }

  private Frame frame(Player viewer, List<? extends Player> players, List<String> seasons) {
    var count =
        players.stream()
            .filter(player -> PlayerVisibility.visibleTo(viewer, player) && viewer.canSee(player))
            .count();
    var header =
        line(base.header(), MessagesCopy.clientOnline(count, viewer.getServer().getMaxPlayers()));
    var footer = line(base.footer(), MessagesCopy.clientWorld(viewer.getWorld().getName()));
    if (!seasons.isEmpty()) {
      footer = line(footer, MessagesCopy.clientSeason(String.join(", ", seasons)));
    }
    return new Frame(header, footer);
  }

  private static Component line(Component base, String line) {
    return base.append(Component.newline()).append(Component.text(line, NamedTextColor.GRAY));
  }

  private static void showFrame(Player player, Frame frame) {
    if (!frame.header().equals(player.playerListHeader())
        || !frame.footer().equals(player.playerListFooter())) {
      player.sendPlayerListHeaderAndFooter(frame.header(), frame.footer());
    }
  }

  private static void showRow(Row row, int order) {
    var name = row.display();
    var player = row.player();
    if (!name.equals(player.playerListName())) {
      player.playerListName(name);
    }
    if (player.getPlayerListOrder() != order) {
      player.setPlayerListOrder(order);
    }
  }
}
