package com.shepherdjerred.thestorm.rwf.adapter.paper;

import com.shepherdjerred.thestorm.rwf.app.store.StatsStore;
import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import com.shepherdjerred.thestorm.rwf.domain.geometry.Spawn;
import com.shepherdjerred.thestorm.rwf.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.rwf.domain.kit.KitSpec;
import com.shepherdjerred.thestorm.rwf.domain.lobby.LobbyLayout;
import com.shepherdjerred.thestorm.rwf.domain.lobby.LobbyStatus;
import com.shepherdjerred.thestorm.rwf.domain.match.Ballot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.function.Consumer;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Location;
import org.bukkit.entity.Display;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.jspecify.annotations.Nullable;

/**
 * The lobby's dressing, as display entities because the lobby's schematic carries no block
 * entities: the rules on the briefing room's screen, the live match board over the vote terrace, a
 * podium display per map on the ballot with its name, author and votes, the leaderboard wall, the
 * free-rotation wall with this week's free kits in its slots, and in each kit alcove the kit's menu
 * icon over its pedestal with its name and summary above. Every entity is tagged, not saved with
 * the world, and swept before the lobby is dressed again, so they are never duplicated. Main thread
 * only.
 */
final class LobbyDisplays {

  static final String RULES = "rules";
  static final String BOARD = "board";
  static final String ITEM = "alcove-item:";
  static final String LABEL = "alcove-label:";
  static final String PODIUM = "podium:";
  static final String LEADERBOARD = "leaderboard:";
  static final String ROTATION = "rotation";
  static final String ROTATION_ITEM = "rotation-item:";
  static final String ROTATION_LABEL = "rotation-label:";

  /** How far above a rotation slot's item its name floats, inside the slot's recess. */
  private static final double SLOT_LABEL_HEIGHT = 0.9;

  /** Wide enough that no rule or kit line wraps. */
  private static final int LINE_WIDTH = 400;

  /**
   * How far above the item its label starts: just over the item, so the whole label fits under the
   * alcove's lintel.
   */
  private static final double LABEL_HEIGHT = 0.45;

  /** How large an alcove's label is drawn, so its lines fit in the alcove's opening. */
  private static final float LABEL_SCALE = 0.6F;

  static final List<String> RULES_LINES = RwfCopy.lobbyRulesLines();

  private final PaperContext context;
  private final Keys keys;
  private final LobbyRoom room;
  private final Supplier<List<KitSpec>> catalog;
  private final KitFactory items;
  private final Consumer<Display> style;
  private final Supplier<List<KitSpec>> rotation;
  private final Supplier<Map<StatsStore.Stat, List<StatsStore.Totals>>> leaders;
  private final Supplier<Boolean> showStats;
  private final Map<String, TextDisplay> texts = new HashMap<>();
  private final Map<String, List<String>> shown = new HashMap<>();
  private List<KitSpec> shownKits = List.of();
  private List<KitSpec> wall = List.of();

  /**
   * What the displays are made of.
   *
   * @param context the shared server services
   * @param keys entity tags
   * @param room the lobby
   * @param kits the kit icons
   * @param catalog the currently admitted kits
   * @param style styles each display once spawned (its billboard)
   * @param rotation this week's free kits, or none while the kit shop is off for everyone here
   * @param leaders the leaderboards as last read
   * @param showStats whether the statistics feature is on
   */
  record Parts(
      PaperContext context,
      Keys keys,
      LobbyRoom room,
      KitFactory kits,
      Supplier<List<KitSpec>> catalog,
      Consumer<Display> style,
      Supplier<List<KitSpec>> rotation,
      Supplier<Map<StatsStore.Stat, List<StatsStore.Totals>>> leaders,
      Supplier<Boolean> showStats) {}

  LobbyDisplays(Parts parts) {
    this.context = parts.context();
    this.keys = parts.keys();
    this.room = parts.room();
    this.items = parts.kits();
    this.catalog = parts.catalog();
    this.style = parts.style();
    this.rotation = parts.rotation();
    this.leaders = parts.leaders();
    this.showStats = parts.showStats();
  }

  private Location at(Spawn spawn) {
    return Places.location(context.lobbyWorld(), spawn);
  }

  private Location at(Vec3 point) {
    return Places.location(context.lobbyWorld(), point);
  }

  /** Sweeps every lobby display left in the world, then dresses the lobby afresh. */
  void open() {
    clear();
    var layout = room.layout();
    var _ = spawnText(at(layout.rules()), RULES, rules());
    texts.put(
        BOARD,
        spawnText(
            at(layout.board()),
            BOARD,
            Component.text(RwfCopy.lobbyBoardTitle(), NamedTextColor.GOLD, TextDecoration.BOLD)));
    for (var i = 0; i < layout.podiums().size(); i++) {
      var part = PODIUM + (i + 1);
      texts.put(
          part,
          spawnText(
              at(layout.podiums().get(i).display()),
              part,
              Component.text(
                  RwfCopy.lobbyPodiumTitle(), NamedTextColor.GOLD, TextDecoration.BOLD)));
    }
    for (var leaderboard : layout.leaderboards()) {
      var part = LEADERBOARD + leaderboard.stat().name().toLowerCase(Locale.ROOT);
      texts.put(
          part,
          spawnText(at(leaderboard.display()), part, Component.text(title(leaderboard.stat()))));
    }
    texts.put(ROTATION, spawnText(at(layout.rotation().header()), ROTATION, rotation(List.of())));
    wall = List.of();
    showWall(rotation.get());
    showKits(catalog.get());
  }

  private void showKits(List<KitSpec> admitted) {
    var layout = room.layout();
    admitted = admitted.stream().filter(kit -> layout.alcove(kit.id()).isPresent()).toList();
    if (admitted.equals(shownKits)) {
      return;
    }
    for (var entity : context.lobbyWorld().getEntities()) {
      if (keys.lobbyPart(entity)
          .filter(part -> part.startsWith(ITEM) || part.startsWith(LABEL))
          .isPresent()) {
        entity.remove();
      }
    }
    for (var kit : admitted) {
      var alcove = layout.alcove(kit.id()).orElseThrow();
      var where = at(alcove.display());
      where.setYaw(alcove.stand().yaw() + 180);
      spawnItem(where, kit, ITEM + kit.id());
      var text = spawnText(where.clone().add(0, LABEL_HEIGHT, 0), LABEL + kit.id(), label(kit));
      text.setTransformation(
          new org.bukkit.util.Transformation(
              new org.joml.Vector3f(),
              new org.joml.AxisAngle4f(),
              new org.joml.Vector3f(LABEL_SCALE, LABEL_SCALE, LABEL_SCALE),
              new org.joml.AxisAngle4f()));
    }
    shownKits = List.copyOf(admitted);
  }

  /**
   * Puts this week's {@code free} kits in the rotation wall's slots, one each in order, and names
   * them in the header; when the week turns or the shop opens, the old ones come down first.
   */
  private void showWall(List<KitSpec> free) {
    if (free.equals(wall)) {
      return;
    }
    for (var entity : context.lobbyWorld().getEntities()) {
      if (keys.lobbyPart(entity)
          .filter(part -> part.startsWith(ROTATION_ITEM) || part.startsWith(ROTATION_LABEL))
          .isPresent()) {
        entity.remove();
      }
    }
    var layout = room.layout().rotation();
    var slots = layout.slots();
    for (var i = 0; i < Math.min(free.size(), slots.size()); i++) {
      var kit = free.get(i);
      var where = at(slots.get(i));
      where.setYaw(layout.stand().yaw() + 180);
      spawnItem(where, kit, ROTATION_ITEM + (i + 1));
      var _ =
          spawnText(
              where.clone().add(0, SLOT_LABEL_HEIGHT, 0),
              ROTATION_LABEL + (i + 1),
              Component.text(kit.name(), NamedTextColor.GREEN, TextDecoration.BOLD));
    }
    var header = texts.get(ROTATION);
    if (header != null) {
      header.text(rotation(free));
    }
    wall = List.copyOf(free);
  }

  /** Redraws the admitted alcoves and changing lobby text. */
  void update(LobbyStatus status, Optional<Ballot> ballot) {
    showKits(catalog.get());
    var board = new ArrayList<>(boardLines(status));
    var free = rotation.get();
    if (!free.isEmpty()) {
      board.add(rotationLine(free));
    }
    showWall(free);
    ballot.filter(Ballot::opened).ifPresent(open -> board.addAll(ballotLines(open)));
    draw(BOARD, board);
    var podiums = room.layout().podiums();
    for (var i = 0; i < podiums.size(); i++) {
      draw(PODIUM + (i + 1), podiumLines(ballot, i));
    }
    var stats = showStats.get();
    for (var leaderboard : room.layout().leaderboards()) {
      var part = LEADERBOARD + leaderboard.stat().name().toLowerCase(Locale.ROOT);
      draw(
          part,
          leaderboardLines(
              leaderboard.stat(),
              stats ? leaders.get().getOrDefault(stat(leaderboard.stat()), List.of()) : List.of(),
              stats));
    }
  }

  private void draw(String part, List<String> lines) {
    var display = texts.get(part);
    if (display == null || lines.equals(shown.get(part))) {
      return;
    }
    var text = Component.text(lines.getFirst(), NamedTextColor.GOLD, TextDecoration.BOLD);
    for (var line : lines.subList(1, lines.size())) {
      text = text.appendNewline().append(Component.text(line, NamedTextColor.WHITE));
    }
    display.text(text);
    shown.put(part, List.copyOf(lines));
  }

  /** Removes every lobby display in the world, tracked or left over. */
  void clear() {
    for (var entity : context.lobbyWorld().getEntities()) {
      if (keys.lobbyPart(entity).isPresent()) {
        entity.remove();
      }
    }
    texts.clear();
    shown.clear();
    shownKits = List.of();
    wall = List.of();
  }

  /** The lobby displays standing in the world now, by part, for tests and diagnostics. */
  Map<String, Integer> standing() {
    var counts = new TreeMap<String, Integer>();
    for (var entity : context.lobbyWorld().getEntities()) {
      keys.lobbyPart(entity).ifPresent(part -> counts.merge(part, 1, Integer::sum));
    }
    return counts;
  }

  private TextDisplay spawnText(Location where, String part, Component text) {
    return context
        .lobbyWorld()
        .spawn(
            where,
            TextDisplay.class,
            display -> {
              display.text(text);
              display.setLineWidth(LINE_WIDTH);
              display.setAlignment(TextDisplay.TextAlignment.CENTER);
              decorate(display, part);
            },
            SpawnReason.CUSTOM);
  }

  private void spawnItem(Location where, KitSpec kit, String part) {
    var _ =
        context
            .lobbyWorld()
            .spawn(
                where,
                ItemDisplay.class,
                display -> {
                  display.setItemStack(items.icon(kit, false));
                  decorate(display, part);
                },
                SpawnReason.CUSTOM);
  }

  private void decorate(Display display, String part) {
    style.accept(display);
    display.setPersistent(false);
    keys.tagLobby(display, part);
  }

  private static Component rules() {
    var text = Component.text(RwfCopy.lobbyRulesTitle(), NamedTextColor.RED, TextDecoration.BOLD);
    for (var line : RULES_LINES) {
      text = text.appendNewline().append(Component.text(line, NamedTextColor.WHITE));
    }
    return text;
  }

  /** The free-rotation wall's header: the week's free kits, or a promise while the shop is off. */
  private static Component rotation(List<KitSpec> free) {
    return Component.text(RwfCopy.lobbyRotationTitle(), NamedTextColor.GREEN, TextDecoration.BOLD)
        .appendNewline()
        .append(
            Component.text(
                free.isEmpty() ? RwfCopy.lobbyRotationSoon() : RwfCopy.lobbyRotationUntilMonday(),
                NamedTextColor.GRAY));
  }

  private static Component label(KitSpec kit) {
    var text = Component.text(kit.name(), NamedTextColor.GOLD, TextDecoration.BOLD);
    for (var line : kit.menu().summary()) {
      text = text.appendNewline().append(Component.text(line, NamedTextColor.GRAY));
    }
    return text.appendNewline()
        .append(Component.text(RwfCopy.lobbyAlcoveCommand(kit.id()), NamedTextColor.YELLOW));
  }

  /** The weekly free kits, as the board shows them. */
  static String rotationLine(List<KitSpec> free) {
    return RwfCopy.lobbyRotationBoardLine(
        String.join(", ", free.stream().map(KitSpec::name).toList()));
  }

  private static String title(LobbyLayout.Leaderboard.Stat stat) {
    return switch (stat) {
      case KILLS -> RwfCopy.lobbyLeaderboardKills();
      case WINS -> RwfCopy.lobbyLeaderboardWins();
      case WIN_STREAK -> RwfCopy.lobbyLeaderboardWinStreak();
    };
  }

  private static StatsStore.Stat stat(LobbyLayout.Leaderboard.Stat stat) {
    return switch (stat) {
      case KILLS -> StatsStore.Stat.KILLS;
      case WINS -> StatsStore.Stat.WINS;
      case WIN_STREAK -> StatsStore.Stat.BEST_WIN_STREAK;
    };
  }

  /** A leaderboard's lines: its title, then each leader with their figure. */
  static List<String> leaderboardLines(
      LobbyLayout.Leaderboard.Stat stat, List<StatsStore.Totals> rows, boolean open) {
    var lines = new ArrayList<String>();
    lines.add(title(stat));
    if (!open) {
      lines.add(RwfCopy.lobbyLeaderboardComingSoon());
      return lines;
    }
    if (rows.isEmpty()) {
      lines.add(RwfCopy.lobbyLeaderboardNobody());
    }
    for (var i = 0; i < rows.size(); i++) {
      lines.add(
          RwfCopy.lobbyLeaderboardRow(i + 1, rows.get(i).name(), rows.get(i).value(stat(stat))));
    }
    return lines;
  }

  /** What podium {@code index} shows: its map, author and votes, or that no vote is open. */
  static List<String> podiumLines(Optional<Ballot> ballot, int index) {
    var open = ballot.filter(Ballot::opened);
    if (open.isEmpty() || index >= open.orElseThrow().candidates().size()) {
      return List.of(RwfCopy.lobbyPodiumTitle(), RwfCopy.lobbyPodiumEmpty());
    }
    var vote = open.orElseThrow();
    var candidate = vote.candidates().get(index);
    var votes = vote.count(candidate.mapId());
    var chosen = vote.chosen().filter(candidate.mapId()::equals).isPresent();
    var lines = new ArrayList<String>();
    lines.add(candidate.name());
    lines.add(RwfCopy.lobbyPodiumAuthor(candidate.author()));
    lines.add(
        votes == 1 ? RwfCopy.lobbyPodiumVotesOne(votes) : RwfCopy.lobbyPodiumVotesMany(votes));
    if (chosen) {
      lines.add(RwfCopy.lobbyPodiumChosen());
    } else if (!vote.closed()) {
      lines.add(RwfCopy.lobbyPodiumHint());
    }
    return lines;
  }

  /** The vote, one line per map with its votes, the winner marked once it closed. */
  static List<String> ballotLines(Ballot ballot) {
    var lines = new ArrayList<String>();
    for (var candidate : ballot.candidates()) {
      var won = ballot.chosen().filter(candidate.mapId()::equals).isPresent();
      var votes = ballot.count(candidate.mapId());
      lines.add(
          RwfCopy.lobbyBallotLine(
              won ? "> " : "",
              candidate.name(),
              votes == 1
                  ? RwfCopy.lobbyPodiumVotesOne(votes)
                  : RwfCopy.lobbyPodiumVotesMany(votes)));
    }
    return lines;
  }

  /** The board's lines: a title, then the map, who is in, and what the match is doing. */
  static List<String> boardLines(LobbyStatus status) {
    var stage =
        switch (status.stage()) {
          case EMPTY -> RwfCopy.lobbyBoardStageEmpty();
          case CANDIDATES -> RwfCopy.lobbyBoardStageCandidates();
          case VOTING -> RwfCopy.lobbyBoardStageVoting(status.secondsLeft());
          case WAITING ->
              status.needed() == 1
                  ? RwfCopy.lobbyBoardStageWaitingOne(status.needed())
                  : RwfCopy.lobbyBoardStageWaitingMany(status.needed());
          case COUNTDOWN -> RwfCopy.lobbyBoardStageCountdown(status.secondsLeft());
          case PREPARING -> RwfCopy.lobbyBoardStagePreparing();
          case PREVIEW -> RwfCopy.lobbyBoardStagePreview();
          case FREEZE -> RwfCopy.lobbyBoardStageFreeze();
          case LIVE -> RwfCopy.lobbyBoardStageLive();
          case ENDED -> RwfCopy.lobbyBoardStageEnded();
          case RESETTING -> RwfCopy.lobbyBoardStageResetting();
        };
    var lines =
        new ArrayList<>(
            List.of(
                RwfCopy.lobbyBoardTitle(),
                RwfCopy.lobbyBoardMap(status.map().orElseGet(RwfCopy::lobbyBoardMapChoosing)),
                RwfCopy.lobbyBoardPlayers(status.humans(), status.bots()),
                stage));
    status.botStatus().ifPresent(lines::add);
    return List.copyOf(lines);
  }

  /** For tests: the displays' current text by part. */
  @Nullable List<String> shownFor(String part) {
    return shown.get(part);
  }
}
