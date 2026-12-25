package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.TabFrameOwner;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.kit.KitBook;
import com.shepherdjerred.thestorm.snd.domain.kit.KitSpec;
import com.shepherdjerred.thestorm.snd.domain.match.Combatant;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot.CombatantView;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import org.bukkit.entity.Player;

/**
 * The tab list's header and footer during a match, once the teams are dealt. The header counts who
 * is alive on each team and their kills; the footer lists the viewer's own team with each member's
 * kit and kills. Enemy kits are never shown, so a Spy stays hidden. Main thread only.
 */
final class MatchTab implements TabFrameOwner {

  /** The most teammates listed; the living and the highest scoring come first. */
  static final int ROSTER = 12;

  private static final Comparator<CombatantView> ORDER =
      Comparator.comparing((CombatantView member) -> !member.alive())
          .thenComparingInt(member -> -member.score().kills())
          .thenComparing(CombatantView::name, String.CASE_INSENSITIVE_ORDER);

  private final MatchRunner runner;

  MatchTab(MatchRunner runner) {
    this.runner = runner;
  }

  @Override
  public boolean owns(UUID player) {
    return runner.memberOf(player).flatMap(Combatant::team).isPresent();
  }

  /** Redraws what {@code players} see, sending only what changed. */
  void render(MatchSnapshot snapshot, List<Player> players) {
    for (var player : players) {
      runner
          .memberOf(player.getUniqueId())
          .flatMap(Combatant::team)
          .ifPresent(team -> show(player, header(snapshot), footer(snapshot, team)));
    }
  }

  private static void show(Player player, Component header, Component footer) {
    if (!header.equals(player.playerListHeader()) || !footer.equals(player.playerListFooter())) {
      player.sendPlayerListHeaderAndFooter(header, footer);
    }
  }

  static Component header(MatchSnapshot snapshot) {
    var teams =
        snapshot.teams().stream()
            .map(team -> {
              var members = members(snapshot, team);
              return MiniCopy.render(
                  SndCopy.richTabTeam(),
                  MiniCopy.component("team", name(team)),
                  MiniCopy.text("alive", members.stream().filter(CombatantView::alive).count()),
                  MiniCopy.text("size", members.size()),
                  MiniCopy.text(
                      "kills", members.stream().mapToInt(member -> member.score().kills()).sum()));
            })
            .toList();
    return Component.text()
        .append(MiniCopy.render(SndCopy.richTabTitle()))
        .append(Component.newline())
        .append(Component.join(JoinConfiguration.newlines(), teams))
        .build();
  }

  static Component footer(MatchSnapshot snapshot, TeamColor team) {
    var members = members(snapshot, team);
    var lines = members.stream().sorted(ORDER).limit(ROSTER).map(MatchTab::row).toList();
    var footer =
        Component.text()
            .append(name(team))
            .append(Component.newline())
            .append(Component.join(JoinConfiguration.newlines(), lines));
    if (members.size() > ROSTER) {
      footer
          .append(Component.newline())
          .append(
              MiniCopy.render(
                  SndCopy.richTabMore(), MiniCopy.text("count", members.size() - ROSTER)));
    }
    return footer.build();
  }

  private static Component row(CombatantView member) {
    var kit = member.kit().flatMap(KitBook::byId).map(KitSpec::name).orElse("");
    return MiniCopy.render(
        member.alive() ? SndCopy.richTabAlive() : SndCopy.richTabOut(),
        MiniCopy.text("player", member.name()),
        MiniCopy.text("kit", kit),
        MiniCopy.text("kills", member.score().kills()));
  }

  private static Component name(TeamColor team) {
    return Component.text(team.displayName(), Scoreboards.color(team));
  }

  private static List<CombatantView> members(MatchSnapshot snapshot, TeamColor team) {
    return snapshot.combatants().stream()
        .filter(member -> member.team().filter(team::equals).isPresent())
        .toList();
  }
}
