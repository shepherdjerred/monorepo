package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelCommands.actions;
import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelCommands.withReady;
import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.refreshViewer;
import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.shown;
import static java.util.Comparator.comparing;
import static java.util.stream.Collectors.joining;
import static java.util.stream.Collectors.toUnmodifiableList;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/** Each court has its own roster. Membership routes unqualified commands to the player's duel. */
final class DuelLobby implements Listener {
  static final String DEFAULT = "copper-gulch";
  static final String RANDOM = "random";
  private final PaperContext context;
  private final DuelMatches matches;
  private final Optional<GameAnnouncements> announcements;

  DuelLobby(PaperContext context, DuelMatches matches, Optional<GameAnnouncements> announcements) {
    this.context = context;
    this.matches = matches;
    this.announcements = announcements;
    matches.all().forEach(duels -> duels.bindLobby(this));
  }

  static String title(String id) {
    return switch (id) {
      case DEFAULT -> ArenaCopy.duelCourtCopper();
      case "the-pit" -> ArenaCopy.duelCourtPit();
      case "fort-ember" -> ArenaCopy.duelCourtFort();
      case RANDOM -> ArenaCopy.duelCourtRandom();
      default -> throw new IllegalArgumentException("Unknown duel arena " + id);
    };
  }

  String home(Player player) {
    var id = player.getUniqueId();
    return matches
        .spectators()
        .watch(id)
        .map(watch -> watch.court().id())
        .or(() -> matches.forPlayer(id).map(Duels::id))
        .orElse(DEFAULT);
  }

  Duels court(String id) {
    return matches.byId(id).orElseThrow();
  }

  List<Duels> free() {
    return matches.all().stream().filter(duels -> duels.current().isEmpty()).toList();
  }

  List<Duels> watchable(Player player) {
    return matches.all().stream().filter(court -> watchable(player, court)).toList();
  }

  boolean watchable(Player player, Duels court) {
    return player.hasPermission(ArenaPermissions.SPECTATE)
        && court
            .current()
            .filter(game ->
                (game.phase() == Duel.Phase.FIGHTING || game.phase() == Duel.Phase.COUNTDOWN)
                    && (game.rules().visibility() == Duel.Visibility.PUBLIC
                        || game.invited(player.getUniqueId())))
            .isPresent();
  }

  void spectate(Player player, String id) {
    var court = court(id);
    if (!watchable(player, court)) {
      Texts.error(player, ArenaCopy.duelSpectatorUnavailable());
      return;
    }
    if (matches.forPlayer(player.getUniqueId()).isPresent()) {
      Texts.error(player, ArenaCopy.duelLocked());
      return;
    }
    if (court.admit(player)) {
      matches.spectators().start(player, court, court.current().orElseThrow());
    }
  }

  void host(Player player, DuelRules rules, String selection) {
    var free = free();
    if (free.isEmpty()) {
      Texts.error(player, ArenaCopy.duelFullHouse());
      return;
    }
    var duels =
        RANDOM.equals(selection)
            ? free.get(context.random().nextInt(free.size()))
            : court(selection);
    if (!duels.open(player, rules)) return;
    if (rules.visibility() == Duel.Visibility.PUBLIC) announce(duels);
    status(player, duels.id());
    refresh(duels);
  }

  private void announce(Duels duels) {
    var match = duels.current().orElseThrow();
    var text =
        ArenaCopy.duelRecruit(
            name(match.host()),
            DuelCommands.sizeName(match.size()),
            title(duels.id()),
            gear(match));
    announcements.ifPresent(channel ->
        context.guarded(
            "announcing a public duel",
            () ->
                channel.announce(
                    "duel:" + duels.id(),
                    GameAnnouncements.Kind.LOBBY_OPENED,
                    GameAnnouncements.line(text, ArenaCopy.duelMenuButton(), "/duel " + duels.id()),
                    GameAnnouncements.Eligibility.everyone())));
  }

  static boolean visible(Duel match, Player player) {
    var id = player.getUniqueId();
    return match.rules().visibility() == Duel.Visibility.PUBLIC
        || match.contains(id)
        || match.invited(id);
  }

  private Optional<Duel> lobby(Player player, Duels duels) {
    var current = duels.current();
    if (current.isEmpty()) Texts.error(player, ArenaCopy.duelClosed());
    else if (!visible(current.orElseThrow(), player)) Texts.error(player, ArenaCopy.duelPrivate());
    else if (current.orElseThrow().phase() != Duel.Phase.LOBBY)
      Texts.error(player, ArenaCopy.duelFighting(title(duels.id())));
    else return current;
    return Optional.empty();
  }

  private Optional<Duel> owned(Player player, Duels duels) {
    return lobby(player, duels)
        .filter(match -> {
          if (match.host().equals(player.getUniqueId())) return true;
          Texts.error(player, ArenaCopy.duelHostOnly());
          return false;
        });
  }

  void set(Player player, DuelMenuSetting setting, String value) {
    var duels = court(home(player));
    owned(player, duels)
        .ifPresent(match -> {
          var before = match.rules();
          if (setting.locked(before)) {
            Texts.error(
                player,
                setting == DuelMenuSetting.KIT
                    ? ArenaCopy.duelFairKitOnly()
                    : ArenaCopy.duelByoOnly());
            return;
          }
          var next = before.with(setting.key(), value);
          if (!match.configure(next)) {
            Texts.error(player, ArenaCopy.duelCannotShrink());
          } else if (next.equals(before)) {
            Texts.info(player, setting.summary(next));
          } else {
            if (before.visibility() != next.visibility()
                && next.visibility() == Duel.Visibility.PUBLIC) announce(duels);
            update(duels, ArenaCopy.duelChanged(setting.label, setting.display(next)));
          }
        });
  }

  List<Player> invitees(Player player) {
    var current =
        court(home(player))
            .current()
            .filter(m -> m.phase() == Duel.Phase.LOBBY && m.host().equals(player.getUniqueId()));
    if (current.isEmpty()) return List.of();
    var match = current.orElseThrow();
    return context.server().getOnlinePlayers().stream()
        .filter(Humans::isHuman)
        .filter(player::canSee)
        .filter(
            p -> matches.forPlayer(p.getUniqueId()).isEmpty() && !match.invited(p.getUniqueId()))
        .sorted(comparing(Player::getName, String.CASE_INSENSITIVE_ORDER))
        .collect(toUnmodifiableList());
  }

  void invite(Player player, String target) {
    var duels = court(home(player));
    owned(player, duels)
        .ifPresent(match -> {
          var found =
              invitees(player).stream()
                  .filter(p -> p.getName().equalsIgnoreCase(target))
                  .findFirst();
          if (found.isEmpty() || !match.invite(found.orElseThrow().getUniqueId())) {
            Texts.error(player, ArenaCopy.duelInviteFailed());
            return;
          }
          var guest = found.orElseThrow();
          var court = title(duels.id());
          Texts.info(
              guest,
              actions(
                  duels.id(),
                  ArenaCopy.duelInvitation(
                      player.getName(), DuelCommands.sizeName(match.size()), court, gear(match))));
          Texts.info(player, ArenaCopy.duelInviteSent(guest.getName(), court));
          refreshViewer(guest, duels);
        });
  }

  void join(Player player, Duel.Team team, String arena) {
    var duels = court(arena);
    lobby(player, duels)
        .ifPresent(match -> {
          var id = player.getUniqueId();
          if (!match.contains(id) && !duels.admit(player)) return;
          if (match.players().get(id) == team) status(player, arena);
          else if (!match.join(id, team)) Texts.error(player, ArenaCopy.duelFull());
          else update(duels, ArenaCopy.duelJoined(player.getName(), teamName(team)));
        });
  }

  void ready(Player player, boolean ready) {
    var duels = court(home(player));
    var open = lobby(player, duels);
    if (open.isEmpty()) return;
    var match = open.orElseThrow();
    var id = player.getUniqueId();
    if (!match.contains(id)) {
      Texts.error(player, ArenaCopy.duelPickTeam());
    } else if (match.isReady(id) == ready) {
      status(player, duels.id());
    } else if (!ready) {
      match.unready(id);
      update(duels, ArenaCopy.duelUnreadyNotice(player.getName()));
    } else if (match.ready(id)) {
      duels.prepare(match);
      refresh(duels);
    } else {
      update(duels, ArenaCopy.duelReadyNotice(player.getName()));
    }
  }

  void leave(Player player) {
    if (matches.spectators().leave(player.getUniqueId())) {
      Texts.info(player, ArenaCopy.duelLeft());
      return;
    }
    court(home(player)).leave(player);
  }

  void departed(Duels duels, UUID id) {
    var guest = context.server().getPlayer(id);
    if (guest != null && shown(guest.getOpenInventory()) != null) guest.closeInventory();
    var name = guest == null ? ArenaCopy.duelGuest() : guest.getName();
    update(duels, ArenaCopy.duelDeparted(name));
  }

  private void update(Duels duels, String message) {
    var match = duels.current().orElseThrow();
    for (var id : match.players().keySet()) {
      var member = context.server().getPlayer(id);
      if (member != null) Texts.info(member, withReady(message, match.isReady(id)));
    }
    refresh(duels);
  }

  private static String gear(Duel match) {
    return match.gear() == Duel.Gear.FAIR
        ? FairEquipment.label(match.rules().kit())
        : ArenaCopy.duelByo();
  }

  static String teamName(Duel.Team team) {
    return team == Duel.Team.RED ? ArenaCopy.duelRed() : ArenaCopy.duelBlue();
  }

  String name(UUID id) {
    var player = context.server().getPlayer(id);
    return player == null ? ArenaCopy.duelOffline() : player.getName();
  }

  List<String> roster(Duel match, Duel.Team team) {
    return match.players().entrySet().stream()
        .filter(e -> e.getValue() == team)
        .map(e -> e.getKey())
        .map(id ->
            match.isReady(id)
                ? ArenaCopy.duelReadyName(name(id))
                : ArenaCopy.duelWaitingName(name(id)))
        .toList();
  }

  private String teamLine(Duel match, Duel.Team team) {
    var names = roster(match, team);
    return names.isEmpty() ? ArenaCopy.duelEmpty() : String.join(", ", names);
  }

  void status(Player player, String arena) {
    var duels = court(arena);
    var court = title(arena);
    var current = duels.current();
    if (current.isEmpty()) {
      Texts.info(
          player,
          GameAnnouncements.line(ArenaCopy.duelUsage(court), ArenaCopy.duelMenuButton(), "/duel"));
      return;
    }
    var game = current.orElseThrow();
    if (game.phase() != Duel.Phase.LOBBY && visible(game, player)) {
      Texts.info(
          player,
          ArenaCopy.duelStanding(
              court, game.round(), game.score(Duel.Team.RED), game.score(Duel.Team.BLUE)));
      return;
    }
    lobby(player, duels)
        .ifPresent(match -> {
          Texts.info(
              player,
              actions(
                  arena,
                  ArenaCopy.duelOpen(
                      name(match.host()),
                      DuelCommands.sizeName(match.size()),
                      court,
                      gear(match))));
          Texts.info(
              player,
              Arrays.stream(DuelMenuSetting.values())
                  .map(setting -> setting.summary(match.rules()))
                  .collect(joining("  ·  ")));
          var teams =
              ArenaCopy.duelTeams(teamLine(match, Duel.Team.RED), teamLine(match, Duel.Team.BLUE));
          var id = player.getUniqueId();
          Texts.info(
              player,
              match.contains(id) ? withReady(teams, match.isReady(id)) : Component.text(teams));
        });
  }

  void menu(Player player) {
    matches
        .forPlayer(player.getUniqueId())
        .ifPresentOrElse(
            duels -> menu(player, duels.id()), () -> DuelMenu.create(this, player, DEFAULT));
  }

  void menu(Player player, String arena) {
    var duels = matches.forPlayer(player.getUniqueId()).orElseGet(() -> court(arena));
    if (duels.current().isEmpty()) DuelMenu.create(this, player, duels.id());
    else lobby(player, duels).ifPresent(duel -> DuelMenu.roster(this, player, duels.id(), duel));
  }

  void refresh(Duels changed) {
    for (var viewer : context.server().getOnlinePlayers()) refreshViewer(viewer, changed);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void click(InventoryClickEvent event) {
    var menu = shown(event.getView());
    if (menu == null) return;
    var blocked = event.isCancelled();
    event.setCancelled(true);
    if (blocked || !(event.getWhoClicked() instanceof Player viewer)) return;
    var click = event.getClick();
    if (click != ClickType.LEFT && click != ClickType.RIGHT) return;
    var slot = event.getRawSlot();
    context
        .scheduler()
        .runOnMainThread(() -> {
          if (viewer.isOnline()
              && viewer.hasPermission(ArenaPermissions.PLAY)
              && shown(viewer.getOpenInventory()) == menu)
            menu.click(viewer, slot, click == ClickType.RIGHT);
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void drag(InventoryDragEvent event) {
    if (shown(event.getView()) != null) event.setCancelled(true);
  }
}
