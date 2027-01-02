package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static java.util.Comparator.comparingDouble;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Passages;
import com.shepherdjerred.thestorm.sndbots.domain.team.Playbook;
import com.shepherdjerred.thestorm.sndbots.domain.team.Posture;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotKind;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamPosture;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.SummonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;

/**
 * Everything one bot knows when it thinks: itself, the world, what it perceives, what the team has
 * shared, and its role.
 */
public record Situation(
    CombatantView self, WorldSnapshot snapshot, Percept percept, Blackboard board, Role role) {

  /** Confidence given to a teammate's report. */
  static final double SHARED_CONFIDENCE = 0.5;

  /** Lowest health a visible enemy may have and still count as nearly dead. */
  static final double LOW_ENEMY_HEALTH = 6;

  /** A planter this close to its bomb arms it whatever the push. */
  static final double PLANT_CLOSE = 12;

  /** Most teammates that chase one enemy that is not nearly dead. */
  public static final int MAX_CHASERS = 2;

  /** An enemy this close is always fair game, however many teammates chase it. */
  static final double POINT_BLANK = 4;

  /**
   * An enemy the bot knows about.
   *
   * @param id who
   * @param pos where, predicted to now
   * @param confidence how sure, 0..1
   * @param visible whether seen this tick
   */
  public record KnownEnemy(CombatantId id, Vec3 pos, double confidence, boolean visible) {}

  public long now() {
    return snapshot.tick();
  }

  /** Known enemies from sight, memory and the blackboard, nearest first. */
  public List<KnownEnemy> knownEnemies() {
    var known = new HashMap<CombatantId, KnownEnemy>();
    for (var view : percept.visible()) {
      known.put(view.id(), new KnownEnemy(view.id(), view.pos(), 1, true));
    }
    percept
        .state()
        .memory()
        .sightings()
        .forEach((id, sighting) -> {
          var confidence = sighting.confidenceAt(now(), Perception.TAU_TICKS);
          if (!known.containsKey(id) && isAlive(id)) {
            known.put(id, new KnownEnemy(id, sighting.predictedPos(now()), confidence, false));
          }
        });
    for (var shared : board.visibleSightings(now())) {
      var existing = known.get(shared.enemy());
      var age = now() - shared.seenTick();
      // Shared memory must produce the same raw decision scores when a seeded match replays.
      var confidence = SHARED_CONFIDENCE * StrictMath.exp(-age / Perception.TAU_TICKS);
      if ((existing == null || existing.confidence() < confidence) && isAlive(shared.enemy())) {
        known.put(shared.enemy(), new KnownEnemy(shared.enemy(), shared.pos(), confidence, false));
      }
    }
    var list = new ArrayList<>(known.values());
    list.sort(
        comparingDouble((KnownEnemy enemy) -> enemy.pos().distanceSquared(self.pos()))
            .thenComparing(KnownEnemy::id));
    return list;
  }

  private boolean isAlive(CombatantId id) {
    return snapshot.combatant(id).map(CombatantView::alive).orElse(false);
  }

  /** The nearest hostile iron golem in sight. */
  public Optional<SummonView> nearestGolem() {
    return percept.summons().stream()
        .filter(summon -> summon.kind() == SummonView.Kind.GOLEM)
        .findFirst();
  }

  /** What to run from: the nearer of the nearest known enemy and a hostile golem in sight. */
  public Optional<Vec3> nearestThreat() {
    var enemy = nearestEnemy().map(KnownEnemy::pos);
    var golem = nearestGolem().map(SummonView::pos);
    if (enemy.isEmpty() || golem.isEmpty()) {
      return enemy.or(() -> golem);
    }
    var mine = self.pos();
    return golem.get().distance(mine) < enemy.get().distance(mine) ? golem : enemy;
  }

  public Optional<KnownEnemy> nearestEnemy() {
    var known = knownEnemies();
    return known.isEmpty() ? Optional.empty() : Optional.of(known.getFirst());
  }

  public Optional<Vec3> sensorPosition() {
    return board.sensor().filter(clue -> clue.fresh(now())).map(clue -> clue.position());
  }

  public List<BombView> ownBombs() {
    return snapshot.bombsOf(self.team());
  }

  public List<BombView> armableBombs() {
    return snapshot.bombsArmableBy(self.team());
  }

  /** The assigned own fuse, or the earliest fuse before the next team deal. */
  public Optional<BombView> litOwnBomb() {
    return board
        .plan()
        .objective()
        .flatMap(snapshot::bomb)
        .filter(bomb -> bomb.threatens(self.team()) && bomb.state().isLit())
        .or(() ->
            snapshot.bombs().stream()
                .filter(bomb -> bomb.threatens(self.team()) && bomb.state().isLit())
                .min(
                    java.util.Comparator.comparingLong(Situation::fuseTicks)
                        .thenComparing(BombView::id)));
  }

  private static long fuseTicks(BombView bomb) {
    return switch (bomb.state()) {
      case BombState.Armed(var ticks) -> ticks;
      case BombState.Defusing(var _, var _, var ticks) -> ticks;
      default -> throw new IllegalArgumentException("defuse target needs a lit fuse");
    };
  }

  /** Elimination victory is pending only while an armed objective still threatens this team. */
  public boolean pendingElimination() {
    return snapshot.aliveEnemiesOf(self.team()).isEmpty() && litOwnBomb().isPresent();
  }

  /** A bomb a teammate is arming right now. */
  public Optional<BombView> bombBeingArmedByUs() {
    return snapshot.bombs().stream()
        .filter(bomb ->
            bomb.state() instanceof BombState.Arming(var team, var _, var _)
                && team.equals(self.team()))
        .findFirst();
  }

  /** The nearest bomb we may arm. */
  public Optional<BombView> nearestArmableBomb() {
    return armableBombs().stream()
        .min(comparingDouble(bomb -> bomb.pos().distanceSquared(self.pos())));
  }

  public Optional<BombView> nearestOwnBomb() {
    return ownBombs().stream().min(comparingDouble(bomb -> bomb.pos().distanceSquared(self.pos())));
  }

  public List<CombatantView> livingAllies() {
    return snapshot.alive(self.team()).stream()
        .filter(view -> !view.id().equals(self.id()))
        .toList();
  }

  /** Whether the team stands or falls with this bot: nobody else lives, and nobody is coming. */
  public boolean isLastAlive() {
    return !board.reinforced() && livingAllies().isEmpty();
  }

  /** The playbook slot the bot holds, if one has been dealt. */
  public Optional<Slot> slot() {
    return board.slotOf(self.id());
  }

  /** Whether the bot holds the slot that arms the team's objective. */
  public boolean holdsPlantSlot() {
    return slot().map(slot -> slot.kind() == SlotKind.PLANT).orElse(false);
  }

  /** The bomb the bot's plant slot names, while it can still be armed. */
  public Optional<BombView> plantTarget() {
    return slot()
        .filter(slot -> slot.kind() == SlotKind.PLANT)
        .flatMap(Slot::bomb)
        .flatMap(snapshot::bomb)
        .filter(bomb -> bomb.armableBy(self.team()) && !bomb.state().isLit())
        .filter(bomb -> planterGoes(bomb));
  }

  /**
   * Whether the planter makes for {@code bomb} now: once the team has pushed far enough up the
   * field, when it is the last one alive, or when the bomb is right there.
   */
  private boolean planterGoes(BombView bomb) {
    return board.plan().push() >= Playbook.PLANT_GO
        || isLastAlive()
        || bomb.pos().distance(self.pos()) <= PLANT_CLOSE;
  }

  /** How many blocks of extra distance each teammate already chasing an enemy counts as. */
  static final double CHASER_DISTANCE = 6;

  /**
   * Known enemies the bot may take on, the nearest and least chased first: those fewer than {@link
   * #MAX_CHASERS} teammates already chase, those nearly dead, and any at point-blank range.
   */
  public List<KnownEnemy> chaseableEnemies() {
    var known = knownEnemies();
    return known.stream()
        .sorted(
            comparingDouble(enemy ->
                enemy.pos().distance(self.pos())
                    + CHASER_DISTANCE * board.chasers(enemy.id(), self.id())))
        .filter(enemy ->
            board.chasers(enemy.id(), self.id()) < MAX_CHASERS
                || enemy.pos().distance(self.pos()) <= POINT_BLANK
                || (enemy.visible()
                    && snapshot
                        .combatant(enemy.id())
                        .map(view -> view.effectiveHealth() <= LOW_ENEMY_HEALTH)
                        .orElse(false)))
        .filter(enemy -> follows(enemy, known))
        .toList();
  }

  /**
   * Whether {@code enemy} is fair game for the team's posture. Press, a reckless bot, and anyone at
   * point-blank range chase as usual. A team hunting the weakest ignores every other team. A team
   * waiting out a fight leaves the two sides of it alone and may take whoever is left.
   */
  private boolean follows(KnownEnemy enemy, List<KnownEnemy> known) {
    var posture = board.plan().posture().orElse(Posture.PRESS);
    if (posture == Posture.PRESS || board.plan().reckless().contains(self.id())) {
      return true;
    }
    if (enemy.pos().distance(self.pos()) <= POINT_BLANK) {
      return true;
    }
    if (posture == Posture.HUNT_WEAKEST) {
      var weak = TeamPosture.weakest(snapshot, self.team());
      if (weak.isEmpty()) {
        return false;
      }
      return snapshot
          .combatant(enemy.id())
          .map(CombatantView::team)
          .filter(weak.orElseThrow()::equals)
          .isPresent();
    }
    return !fighting(enemy, known);
  }

  /** Whether {@code enemy} is within {@link Passages#FIGHT} of a known enemy from another team. */
  private boolean fighting(KnownEnemy enemy, List<KnownEnemy> known) {
    var team = snapshot.combatant(enemy.id()).map(CombatantView::team);
    if (team.isEmpty()) {
      return false;
    }
    return known.stream()
        .anyMatch(other -> {
          if (other.id().equals(enemy.id())) {
            return false;
          }
          var otherTeam = snapshot.combatant(other.id()).map(CombatantView::team);
          return otherTeam.isPresent()
              && !otherTeam.orElseThrow().equals(team.orElseThrow())
              && other.pos().distance(enemy.pos()) <= Passages.FIGHT;
        });
  }

  /** The teammate holding {@link Role#PLANT}, if alive. */
  public Optional<CombatantView> planter() {
    return board.holders(Role.PLANT).stream()
        .filter(id -> !id.equals(self.id()))
        .map(snapshot::combatant)
        .flatMap(Optional::stream)
        .filter(CombatantView::alive)
        .findFirst();
  }
}
