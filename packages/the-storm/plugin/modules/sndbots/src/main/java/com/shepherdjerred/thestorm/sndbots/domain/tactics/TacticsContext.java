package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.HealthRoutes;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph.SearchWorkspace;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavPath;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Quirk;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.Optional;
import java.util.Set;
import java.util.function.IntToDoubleFunction;
import java.util.function.IntUnaryOperator;
import org.jspecify.annotations.Nullable;

/**
 * What the think step needs that does not change during a match.
 *
 * @param nav the baked map
 * @param levers the bot's levers
 * @param style the bot's play style
 * @param kit the kit it plays
 * @param archetype its personality's archetype, which bends the utilities and fighting range
 * @param quirks its personality's habits; LATE_TO_EVERYTHING delays its first move
 * @param seed the bot's own seed for this match (match seed mixed with the bot), for route noise
 *     and quirk timing
 * @param moment what this thought has of its own, or null for nothing
 */
public record TacticsContext(
    NavArtifact nav,
    Levers levers,
    Style style,
    Kit kit,
    Archetype archetype,
    Set<Quirk> quirks,
    long seed,
    @Nullable Moment moment) {

  /**
   * What holds for one thought only.
   *
   * @param workspace exclusively owned batch scratch, or null for allocating offline callers
   * @param now the ground as it is, where it is not as it was baked
   */
  public record Moment(@Nullable SearchWorkspace workspace, Optional<BlockView> now) {
    private static final Moment ANY = new Moment(null, Optional.empty());
  }

  private Moment current() {
    return moment == null ? Moment.ANY : moment;
  }

  private TacticsContext at(Moment next) {
    return new TacticsContext(nav, levers, style, kit, archetype, quirks, seed, next);
  }

  public TacticsContext withWorkspace(NavGraph.SearchWorkspace scratch) {
    return at(new Moment(scratch, current().now()));
  }

  /** The same, but facing its enemies on the ground as it is {@code now}. */
  public TacticsContext over(BlockView now) {
    return at(new Moment(workspace(), Optional.of(now)));
  }

  private @Nullable SearchWorkspace workspace() {
    return current().workspace();
  }

  /** Whether the ground may no longer be as it was baked. */
  boolean overLiveGround() {
    return current().now().isPresent();
  }

  /** What stands between two bodies: the map as it was baked, or the ground as it is now. */
  CellGrid ground() {
    return current().now().<CellGrid>map(now -> now).orElseGet(nav::grid);
  }

  public Optional<NavPath> path(int from, int to, IntToDoubleFunction penalty) {
    var scratch = workspace();
    return scratch == null
        ? nav.graph().path(from, to, penalty)
        : nav.graph().path(from, to, penalty, scratch);
  }

  public Optional<HealthRoutes.Route> route(HealthRoutes.Request request, IntUnaryOperator damage) {
    return HealthRoutes.find(nav.graph(), request, damage, workspace());
  }

  public Optional<HealthRoutes.Route> route(
      HealthRoutes.Request request, HealthRoutes.EdgePolicy edges) {
    return HealthRoutes.find(nav.graph(), request, edges, workspace());
  }

  /** The shortest and longest a late bot waits before its first move, in ticks. */
  public static final int LATE_MIN_TICKS = 40;

  public static final int LATE_SPREAD_TICKS = 60;

  public TacticsContext {
    quirks = Set.copyOf(quirks);
  }

  public boolean hasGapples() {
    return kit.hasGapples();
  }

  public boolean hasRewind() {
    return kit.hasAbility();
  }

  public ArchetypeBias bias() {
    return ArchetypeBias.of(archetype);
  }

  public ArchetypeBias.Range keep() {
    return ArchetypeBias.keep(kit, archetype, levers);
  }

  /** How long the bot stands at the start of its first life: 0, or 2 to 5 s when late. */
  public int lateStartTicks() {
    if (!quirks.contains(Quirk.LATE_TO_EVERYTHING)) {
      return 0;
    }
    return LATE_MIN_TICKS + (int) Math.floorMod(seed, (long) LATE_SPREAD_TICKS);
  }
}
