package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.icon;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Fighter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Read-only inventories. All database reads and summarization finish before touching Paper. */
record DuelRecords(DuelLobby lobby) {
  private static final int PAGE = 45;

  private static final class Totals {
    final String name;
    final Map<String, Double> totals = new HashMap<>();
    int wins;
    int losses;
    int draws;
    int run;
    int best;

    Totals(String name) {
      this.name = name;
    }

    void accept(Fighter fighter, DuelReport result) {
      fighter.stats().forEach((key, value) -> totals.merge(key, value, Double::sum));
      if (result.outcome().score().winner().equals(fighter.team())) {
        wins++;
        best = Math.max(best, ++run);
      } else {
        run = 0;
        if (result.outcome().score().winner().equals("draw")) draws++;
        else losses++;
      }
    }

    int games() {
      return wins + losses + draws;
    }

    long metric(String key) {
      return Math.round(totals.getOrDefault(key, 0.0));
    }

    List<String> lines() {
      return List.of(
          ArenaCopy.historySummary(games(), Math.round(100.0 * wins / games())),
          ArenaCopy.historyPerformance(metric("kills"), metric("deaths"), metric("assists")),
          ArenaCopy.historyDamage(metric("damageDealt"), metric("damageTaken")),
          ArenaCopy.historyAccuracy(
              Math.round(100.0 * metric("arrowsHit") / Math.max(1, metric("arrowsFired"))), best));
    }
  }

  private record Row(String title, List<String> lines, List<Row> children) {}

  void show(Player viewer, String mode, String target) {
    var context = lobby.context();
    var id = viewer.getUniqueId();
    if (mode.equals("top") && !viewer.hasPermission(ArenaPermissions.TOP)) return;
    var store = context.history();
    if (store.isEmpty()) {
      DuelTexts.error(viewer, ArenaCopy.historyUnavailable());
      return;
    }
    var _ =
        store
            .orElseThrow()
            .visible(id, !mode.equals("top"))
            .thenApplyAsync(
                matches -> rows(matches, id, mode, target), context.compute().executor())
            .whenCompleteAsync(
                (rows, error) -> {
                  if (!viewer.isOnline() || context.inArena(id)) return;
                  if (error != null) {
                    context.logger().error("Loading duel history failed", error);
                    DuelTexts.error(viewer, ArenaCopy.historyUnavailable());
                  } else page(viewer, rows, 0, Optional.empty());
                },
                context.mainThread());
  }

  private static Optional<Fighter> byId(DuelReport report, UUID id) {
    return report.roster().players().stream().filter(p -> p.uuid().equals(id)).findFirst();
  }

  private static List<Row> rows(List<DuelReport> reports, UUID viewer, String mode, String target) {
    if (mode.equals("history"))
      return reports.stream()
          .filter(r -> byId(r, viewer).isPresent())
          .map(DuelRecords::match)
          .toList();
    var compare = mode.equals("compare");
    var top = mode.equals("top");
    var selected =
        reports.stream()
            .flatMap(r -> r.roster().players().stream())
            .filter(f -> f.name().equalsIgnoreCase(target))
            .map(Fighter::uuid)
            .findFirst();
    if (!top && selected.isEmpty()) return List.of();
    var focus = top || compare ? viewer : selected.orElseThrow();
    var included =
        top
            ? reports
            : reports.stream()
                .filter(r -> relevant(r, viewer, selected.orElseThrow(), compare))
                .toList();
    var history = top ? List.<Row>of() : included.stream().map(DuelRecords::match).toList();
    return summary(
        included,
        top ? Optional.empty() : Optional.of(focus),
        compare ? Optional.of(ArenaCopy.historyCompare(target)) : Optional.empty(),
        history);
  }

  private static List<Row> summary(
      List<DuelReport> included, Optional<UUID> focus, Optional<String> title, List<Row> history) {
    Map<UUID, Totals> totals = new HashMap<>();
    for (var report : included) {
      for (var f : report.roster().players()) {
        if (focus.isEmpty() || focus.orElseThrow().equals(f.uuid()))
          totals.computeIfAbsent(f.uuid(), _ -> new Totals(f.name())).accept(f, report);
      }
    }
    return totals.values().stream()
        .sorted(Comparator.comparingInt((Totals t) -> t.wins).reversed().thenComparing(t -> t.name))
        .map(t ->
            new Row(
                ArenaCopy.historyStats(title.orElse(t.name), t.wins, t.losses, t.draws),
                t.lines(),
                history))
        .toList();
  }

  private static boolean relevant(DuelReport report, UUID viewer, UUID selected, boolean compare) {
    var rival = byId(report, selected);
    if (!compare) return rival.isPresent();
    return rival
        .flatMap(other -> byId(report, viewer).filter(me -> !me.team().equals(other.team())))
        .isPresent();
  }

  private static Row match(DuelReport report) {
    List<Row> details = new ArrayList<>();
    for (var p : report.roster().players()) {
      var t = new Totals(p.name());
      t.accept(p, report);
      details.add(new Row(p.name() + " · " + p.team(), t.lines(), List.of()));
    }
    for (var round : report.outcome().rounds())
      details.add(
          new Row(
              ArenaCopy.historyRound(round.round(), round.winner(), round.durationMs() / 1000),
              List.of(),
              List.of()));
    var score =
        ArenaCopy.historyScore(report.outcome().score().red(), report.outcome().score().blue());
    return new Row(
        ArenaCopy.historyResult(
            DuelLobby.title(report.venue().court()),
            report.venue().format(),
            report.venue().kit(),
            score),
        List.of(
            java.time.Instant.ofEpochMilli(report.outcome().startedAt()).toString(),
            ArenaCopy.historyDetails()),
        List.copyOf(details));
  }

  private void page(Player owner, List<Row> rows, int start, Optional<DuelMenu> parent) {
    var view = DuelMenu.draft(lobby, owner, ArenaCopy.historyTitle());
    var color = NamedTextColor.AQUA;
    if (rows.isEmpty())
      view.button(22, icon(Material.PAPER, color, ArenaCopy.historyEmpty()), _ -> {});
    for (int i = start; i < Math.min(start + PAGE, rows.size()); i++) {
      var row = rows.get(i);
      var item = row.children().isEmpty() ? Material.PAPER : Material.BOOK;
      view.button(
          i - start,
          icon(item, color, row.title(), row.lines().toArray(String[]::new)),
          _ -> {
            if (!row.children().isEmpty()) page(owner, row.children(), 0, Optional.of(view));
          });
    }
    if (start > 0)
      view.button(
          45,
          icon(Material.ARROW, color, ArenaCopy.historyPrevious()),
          _ -> page(owner, rows, start - PAGE, parent));
    if (start + PAGE < rows.size())
      view.button(
          53,
          icon(Material.ARROW, color, ArenaCopy.historyNext()),
          _ -> page(owner, rows, start + PAGE, parent));
    navigation(owner, view, parent);
    view.open();
  }

  private void navigation(Player owner, DuelMenu view, Optional<DuelMenu> parent) {
    var color = NamedTextColor.AQUA;
    view.button(
        47,
        icon(Material.PLAYER_HEAD, color, ArenaCopy.historyOwn()),
        _ -> show(owner, "stats", owner.getName()));
    if (parent.isPresent())
      view.button(
          49,
          icon(Material.ARROW, color, ArenaCopy.historyPrevious()),
          _ -> parent.orElseThrow().open());
    else
      view.button(
          49,
          icon(Material.WRITABLE_BOOK, color, ArenaCopy.historyRecent()),
          _ -> show(owner, "history", owner.getName()));
    if (owner.hasPermission(ArenaPermissions.TOP))
      view.button(
          51,
          icon(Material.GOLD_INGOT, color, ArenaCopy.historyTop()),
          _ -> show(owner, "top", ""));
  }
}
