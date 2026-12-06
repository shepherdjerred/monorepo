package com.shepherdjerred.thestorm.skills.adapter.integrations;

import static java.util.Comparator.comparing;
import static java.util.Comparator.comparingLong;
import static java.util.Comparator.reverseOrder;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Wires town block-break protection into {@link SkillRuntime} and computes per-town and top-town
 * skill rankings from {@link TownRead}, {@link TownMembership}, and {@link SkillLevels}.
 */
public final class TownSkillRankings {

  private static final int TOWN_PAGE_SIZE = 25;
  private static final int MAX_TOWN_PAGES = 20;

  /** Optional town ports discovered from {@code context.services()}. */
  public record Ports(
      Optional<Protection> protection,
      Optional<TownRead> townRead,
      Optional<TownMembership> membership,
      Optional<TownDirectory> townDirectory) {}

  /** Aggregated skill standing for one player town. */
  public record TownSkillSummary(
      UUID townId,
      String townName,
      int memberCount,
      long totalPowerLevel,
      double averagePowerLevel,
      Optional<Skill> topSkill) {}

  private record TownRoster(UUID id, String name, List<UUID> members) {}

  private final SkillLevels levels;
  private final Ports ports;

  public TownSkillRankings(SkillRuntime runtime, SkillLevels levels, Ports ports) {
    this.levels = levels;
    this.ports = ports;
    ports
        .protection()
        .ifPresent(protection ->
            runtime.setBlockBreakGuard((player, block) ->
                protection
                    .check(player.getUniqueId(), ProtectedAction.BREAK, block.getLocation())
                    .isAllowed()));
  }

  /**
   * Computes the skill summary for the town {@code playerId} belongs to. Call on the main thread so
   * town state is snapshotted safely; the returned future completes asynchronously.
   */
  public CompletableFuture<Optional<TownSkillSummary>> townSummary(UUID playerId) {
    if (ports.townRead().isEmpty() || ports.membership().isEmpty()) {
      return CompletableFuture.completedFuture(Optional.empty());
    }
    var townIdOpt = ports.membership().orElseThrow().townIdOf(playerId);
    if (townIdOpt.isEmpty()) {
      return CompletableFuture.completedFuture(Optional.empty());
    }
    var townId = townIdOpt.orElseThrow();
    var townRead = ports.townRead().orElseThrow();
    var members = townRead.members(townId);
    var townName = resolveTownName(townId, townRead);
    if (members.isEmpty()) {
      return CompletableFuture.completedFuture(
          Optional.of(new TownSkillSummary(townId, townName, 0, 0L, 0.0, Optional.empty())));
    }
    var roster = new TownRoster(townId, townName, members);
    return levels
        .progressForAll(members)
        .thenApply(progressByPlayer -> Optional.of(summarize(roster, progressByPlayer)));
  }

  /**
   * Computes the top {@code limit} player towns ordered by total skill power level. Call on the
   * main thread so town rosters are snapshotted safely; the returned future completes
   * asynchronously.
   */
  public CompletableFuture<List<TownSkillSummary>> topTowns(int limit) {
    if (limit <= 0 || ports.townRead().isEmpty() || ports.townDirectory().isEmpty()) {
      return CompletableFuture.completedFuture(List.of());
    }
    var rosters =
        snapshotRosters(ports.townRead().orElseThrow(), ports.townDirectory().orElseThrow());
    if (rosters.isEmpty()) {
      return CompletableFuture.completedFuture(List.of());
    }
    var allMembers = new LinkedHashSet<UUID>();
    for (var roster : rosters) {
      allMembers.addAll(roster.members());
    }
    if (allMembers.isEmpty()) {
      return CompletableFuture.completedFuture(
          rosters.stream()
              .map(r -> summarize(r, Map.of()))
              .sorted(RANKING_ORDER)
              .limit(limit)
              .toList());
    }
    return levels
        .progressForAll(allMembers)
        .thenApply(progressByPlayer ->
            rosters.stream()
                .map(roster -> summarize(roster, progressByPlayer))
                .sorted(RANKING_ORDER)
                .limit(limit)
                .toList());
  }

  private static final Comparator<TownSkillSummary> RANKING_ORDER =
      comparingLong(TownSkillSummary::totalPowerLevel)
          .reversed()
          .thenComparing(TownSkillSummary::townName, String.CASE_INSENSITIVE_ORDER);

  private String resolveTownName(UUID townId, TownRead townRead) {
    if (ports.townDirectory().isEmpty()) {
      return townId.toString();
    }
    var directory = ports.townDirectory().orElseThrow();
    for (var roster : snapshotRosters(townRead, directory)) {
      if (roster.id().equals(townId)) {
        return roster.name();
      }
    }
    return townId.toString();
  }

  private static List<TownRoster> snapshotRosters(TownRead townRead, TownDirectory directory) {
    var rosters = new ArrayList<TownRoster>();
    for (int page = 1; page <= MAX_TOWN_PAGES; page++) {
      var listing = townRead.page(page, TOWN_PAGE_SIZE);
      if (listing.towns().isEmpty()) {
        break;
      }
      for (var summary : listing.towns()) {
        if (!summary.isPlayerTown()) {
          continue;
        }
        directory
            .named(summary.name())
            .ifPresent(named ->
                rosters.add(
                    new TownRoster(named.id(), named.name(), townRead.members(named.id()))));
      }
      if (listing.towns().size() < TOWN_PAGE_SIZE) {
        break;
      }
    }
    return List.copyOf(rosters);
  }

  private static TownSkillSummary summarize(
      TownRoster roster, Map<UUID, SkillProgress> progressByPlayer) {
    long totalPower = 0L;
    var skillTotals = new EnumMap<Skill, Long>(Skill.class);
    for (var memberId : roster.members()) {
      var progress = progressByPlayer.get(memberId);
      if (progress == null) {
        continue;
      }
      totalPower += progress.powerLevel();
      for (var skill : Skill.values()) {
        skillTotals.merge(skill, (long) progress.level(skill), Long::sum);
      }
    }
    int memberCount = roster.members().size();
    double average = memberCount == 0 ? 0.0 : (double) totalPower / memberCount;
    var topSkill =
        skillTotals.entrySet().stream()
            .filter(entry -> entry.getValue() > 0L)
            .max(
                comparing((Map.Entry<Skill, Long> entry) -> entry.getValue())
                    .thenComparing(entry -> entry.getKey().id(), reverseOrder()))
            .map(Map.Entry::getKey);
    return new TownSkillSummary(
        roster.id(), roster.name(), memberCount, totalPower, average, topSkill);
  }
}
