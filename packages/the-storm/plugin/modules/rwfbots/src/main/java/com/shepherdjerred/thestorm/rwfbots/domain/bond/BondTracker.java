package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import com.shepherdjerred.thestorm.rwfbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.rwfbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.rwfbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.rwfbots.domain.world.WorldSnapshot;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Pure per-match bonding state machine. Tracks proximity auras, sustained stands, clutch saves,
 * shared objectives, rival duels, and clutch wins for every human-bot pair in a match, then emits
 * immutable {@link BondMatchDelta} settlements when the match ends.
 */
public final class BondTracker {

  private static final long SEPARATION_GRACE_TICKS = 200L;
  private static final double CLUTCH_SAVE_RADIUS = 20.0;
  private static final double CO_OBJECTIVE_RADIUS = 10.0;
  private static final int CLUTCH_TEAM_SIZE_THRESHOLD = 3;

  /** Stable key identifying a human player and a bot personality. */
  public record PairKey(UUID human, String personalityId) {

    public PairKey {
      if (personalityId.isBlank()) {
        throw new IllegalArgumentException("personality id must not be blank");
      }
    }
  }

  /** Active proximity aura currently benefiting a combatant. */
  public record ActiveAura(UUID partner, String personalityId, BondLevel level) {}

  /**
   * Initial match state required to construct a {@link BondTracker}.
   *
   * @param mapId the map being played
   * @param settings bonding thresholds and windows
   * @param botPersonalities map of bot combatant UUID to personality id
   * @param teams map of every combatant UUID (humans and bots) to team id
   * @param existingBonds previously stored bonds for players in this match
   * @param startTick the match start tick
   */
  public record Setup(
      String mapId,
      BondSettings settings,
      Map<UUID, String> botPersonalities,
      Map<UUID, TeamId> teams,
      Map<PairKey, BondRecord> existingBonds,
      long startTick) {

    public Setup {
      if (mapId.isBlank()) {
        throw new IllegalArgumentException("map id must not be blank");
      }
      if (startTick < 0) {
        throw new IllegalArgumentException("startTick must not be negative: " + startTick);
      }
      botPersonalities = Map.copyOf(botPersonalities);
      teams = Map.copyOf(teams);
      existingBonds = Map.copyOf(existingBonds);
    }
  }

  /**
   * Details of a completed bomb plant or defuse event.
   *
   * @param actor the combatant who completed the fuse action
   * @param bombId the bomb identifier
   * @param armed true for plant, false for defuse
   * @param nuke whether the bomb is a nuke
   * @param contributors combatants who contributed progress to the objective
   */
  public record ObjectiveWork(
      UUID actor, String bombId, boolean armed, boolean nuke, Set<UUID> contributors) {

    public ObjectiveWork {
      if (bombId.isBlank()) {
        throw new IllegalArgumentException("bombId must not be blank");
      }
      contributors = Set.copyOf(contributors);
    }
  }

  private record DamageMark(UUID attacker, long tick, double healthAfter) {}

  private record PairIdentity(UUID human, UUID bot, String personalityId, TeamId humanTeam) {}

  private record KillContext(UUID victim, UUID killer, long tick, Instant now) {}

  private record MemorySpec(BondMemory.Kind kind, int detailCount, String roleTag, Instant now) {}

  private static final class CombatantState {
    Vec3 pos;
    double health;
    boolean alive;
    long lastUpdatedTick;

    CombatantState(Vec3 pos, double health, boolean alive, long lastUpdatedTick) {
      this.pos = pos;
      this.health = health;
      this.alive = alive;
      this.lastUpdatedTick = lastUpdatedTick;
    }
  }

  private static final class PairState {
    final PairIdentity id;
    final BondLevel level;

    boolean auraActive;
    int sharedKills;
    int currentStandKills;
    int bestStandKills;
    long lastStandKillTick = -1L;
    long separatedSinceTick = -1L;
    int clutchSaves;
    int coObjectives;
    boolean clutchMomentOccurred;
    final List<BondMemory> memories = new ArrayList<>();

    PairState(PairIdentity id, BondLevel level) {
      this.id = id;
      this.level = level;
    }
  }

  private static final class RivalState {
    final PairIdentity id;
    final BondLevel level;

    int rivalKills;
    final List<BondMemory> memories = new ArrayList<>();

    RivalState(PairIdentity id, BondLevel level) {
      this.id = id;
      this.level = level;
    }
  }

  private final String mapId;
  private final BondSettings settings;
  private final Map<UUID, TeamId> teams;
  private final List<PairState> alliedPairs = new ArrayList<>();
  private final List<RivalState> rivalPairs = new ArrayList<>();
  private final Map<UUID, CombatantState> combatants = new HashMap<>();
  private final Map<UUID, Map<UUID, DamageMark>> recentDamage = new HashMap<>();
  private final Map<UUID, ActiveAura> activeAuras = new HashMap<>();

  /** Constructs a tracker for one match from {@code setup}. */
  public BondTracker(Setup setup) {
    this.mapId = setup.mapId();
    this.settings = setup.settings();
    this.teams = setup.teams();
    initPairs(setup);
  }

  /** Updates cached positions/health, proximity auras, and stand decay/separation timers. */
  public List<BondLiveEvent> onTick(
      WorldSnapshot snapshot, Map<CombatantId, UUID> combatantToUuid) {
    var tick = snapshot.tick();
    updateCombatantCache(snapshot, combatantToUuid);
    var events = new ArrayList<BondLiveEvent>();
    var auraDirty = false;
    for (var pair : alliedPairs) {
      if (updateAlliedTick(pair, tick, events)) {
        auraDirty = true;
      }
    }
    if (auraDirty) {
      rebuildAuras();
    }
    return List.copyOf(events);
  }

  /** Records damage dealt to {@code victim} for shared-kill assist and clutch-save detection. */
  public void onDamaged(UUID victim, Optional<UUID> attacker, double healthAfter, long tick) {
    var state = combatants.get(victim);
    if (state != null) {
      state.health = healthAfter;
      state.lastUpdatedTick = tick;
    }
    if (attacker.isPresent() && !attacker.get().equals(victim)) {
      var attackerId = attacker.get();
      recentDamage
          .computeIfAbsent(victim, _ -> new HashMap<>())
          .put(attackerId, new DamageMark(attackerId, tick, healthAfter));
    }
  }

  /** Processes a combatant death for stand sealing, shared kills, clutch saves, and rival duels. */
  public List<BondLiveEvent> onDied(UUID victim, Optional<UUID> killer, long tick, Instant now) {
    markDead(victim, tick);
    var events = new ArrayList<BondLiveEvent>();
    var auraDirty = false;
    for (var pair : alliedPairs) {
      if (victim.equals(pair.id.human()) || victim.equals(pair.id.bot())) {
        if (handlePartnerDeath(pair, events)) {
          auraDirty = true;
        }
      } else if (killer.isPresent() && isEnemyKillByPair(pair, victim, killer.get())) {
        handleEnemyKill(pair, new KillContext(victim, killer.get(), tick, now), events);
      }
    }
    if (killer.isPresent()) {
      checkRivalKills(new KillContext(victim, killer.get(), tick, now), events);
    }
    if (auraDirty) {
      rebuildAuras();
    }
    return List.copyOf(events);
  }

  /** Processes a completed bomb plant or defuse for co-objective credit and memories. */
  public List<BondLiveEvent> onObjective(ObjectiveWork work, long tick, Instant now) {
    if (tick < 0) {
      throw new IllegalArgumentException("tick must not be negative: " + tick);
    }
    var events = new ArrayList<BondLiveEvent>();
    for (var pair : alliedPairs) {
      if (!qualifiesForCoObjective(pair, work)) {
        continue;
      }
      pair.coObjectives++;
      var kind = work.armed() ? BondMemory.Kind.CO_PLANT : BondMemory.Kind.CO_DEFUSE;
      var roleTag = work.nuke() ? "NUKE" : "BOMB";
      pair.memories.add(
          buildMemory(pair.id, new MemorySpec(kind, pair.coObjectives, roleTag, now)));
      events.add(
          new BondLiveEvent.CoObjective(
              pair.id.human(),
              pair.id.bot(),
              pair.id.personalityId(),
              work.bombId(),
              work.armed(),
              work.nuke()));
    }
    return List.copyOf(events);
  }

  /** O(1) lookup of the strongest active proximity aura currently benefiting {@code combatant}. */
  public Optional<ActiveAura> activeAura(UUID combatant) {
    return Optional.ofNullable(activeAuras.get(combatant));
  }

  /** Whether {@code combatant} currently receives a co-op bomb fuse bonus from an active aura. */
  public boolean coWorkingBomb(UUID combatant, String bombId) {
    return !bombId.isBlank() && activeFuseBonus(combatant) > 0;
  }

  /** Bonus fuse seconds granted by {@code combatant}'s active proximity aura (0 if none). */
  public int activeFuseBonus(UUID combatant) {
    var aura = activeAuras.get(combatant);
    return aura == null ? 0 : aura.level().bonusFuseSeconds();
  }

  /**
   * Seals all active stands and produces immutable match deltas for every allied pair and every
   * bonded opposite-team rival pair.
   */
  public List<BondMatchDelta> finish(Optional<TeamId> winner, Instant now) {
    var deltas = new ArrayList<BondMatchDelta>(alliedPairs.size() + rivalPairs.size());
    for (var pair : alliedPairs) {
      deltas.add(finishAllied(pair, winner, now));
    }
    for (var rival : rivalPairs) {
      deltas.add(finishRival(rival, winner));
    }
    return List.copyOf(deltas);
  }

  /** Current active stand kill counts by combatant UUID, for debug inspection. */
  public Map<UUID, Integer> activeStandKills() {
    var result = new HashMap<UUID, Integer>();
    for (var pair : alliedPairs) {
      if (pair.currentStandKills > 0) {
        result.merge(pair.id.human(), pair.currentStandKills, Math::max);
        result.merge(pair.id.bot(), pair.currentStandKills, Math::max);
      }
    }
    return Map.copyOf(result);
  }

  private BondMatchDelta finishAllied(PairState pair, Optional<TeamId> winner, Instant now) {
    sealStand(pair);
    var won = winner.isPresent() && winner.get().equals(pair.id.humanTeam());
    var clutchWin =
        won && isAlive(pair.id.human()) && isAlive(pair.id.bot()) && pair.clutchMomentOccurred;
    if (clutchWin) {
      pair.memories.add(
          buildMemory(pair.id, new MemorySpec(BondMemory.Kind.CLUTCH_WIN, 1, "", now)));
    }
    var merged = BondMemory.merge(List.of(), pair.memories, settings.maxMemoriesPerPair());
    return new BondMatchDelta(
        pair.id.human(),
        pair.id.personalityId(),
        true,
        won,
        pair.sharedKills,
        pair.bestStandKills,
        pair.clutchSaves,
        pair.coObjectives,
        clutchWin,
        0,
        merged);
  }

  private BondMatchDelta finishRival(RivalState rival, Optional<TeamId> winner) {
    var won = winner.isPresent() && winner.get().equals(rival.id.humanTeam());
    var merged = BondMemory.merge(List.of(), rival.memories, settings.maxMemoriesPerPair());
    return new BondMatchDelta(
        rival.id.human(),
        rival.id.personalityId(),
        false,
        won,
        0,
        0,
        0,
        0,
        false,
        rival.rivalKills,
        merged);
  }

  private void initPairs(Setup setup) {
    var humans = new ArrayList<UUID>();
    var bots = new ArrayList<UUID>();
    for (var member : setup.teams().keySet()) {
      if (setup.botPersonalities().containsKey(member)) {
        bots.add(member);
      } else {
        humans.add(member);
      }
    }
    for (var human : humans) {
      registerPairsForHuman(setup, human, bots);
    }
  }

  private void registerPairsForHuman(Setup setup, UUID human, List<UUID> bots) {
    var humanTeam = setup.teams().get(human);
    if (humanTeam == null) {
      return;
    }
    for (var bot : bots) {
      var botTeam = setup.teams().get(bot);
      var personalityId = setup.botPersonalities().get(bot);
      if (botTeam == null || personalityId == null) {
        continue;
      }
      var existing = setup.existingBonds().get(new PairKey(human, personalityId));
      var level = existing == null ? BondLevel.STRANGER : existing.level();
      var identity = new PairIdentity(human, bot, personalityId, humanTeam);
      if (humanTeam.equals(botTeam)) {
        alliedPairs.add(new PairState(identity, level));
      } else if (level.rank() >= 1) {
        rivalPairs.add(new RivalState(identity, level));
      }
    }
  }

  private void updateCombatantCache(
      WorldSnapshot snapshot, Map<CombatantId, UUID> combatantToUuid) {
    var tick = snapshot.tick();
    for (var view : snapshot.combatants()) {
      var uuid = combatantToUuid.get(view.id());
      if (uuid == null) {
        continue;
      }
      var existing = combatants.get(uuid);
      if (existing == null) {
        combatants.put(uuid, new CombatantState(view.pos(), view.health(), view.alive(), tick));
      } else {
        existing.pos = view.pos();
        existing.alive = view.alive();
        if (tick >= existing.lastUpdatedTick) {
          existing.health = view.health();
          existing.lastUpdatedTick = tick;
        }
      }
    }
  }

  private boolean updateAlliedTick(PairState pair, long tick, List<BondLiveEvent> events) {
    var bothAlive = isAlive(pair.id.human()) && isAlive(pair.id.bot());
    var inProximity =
        bothAlive
            && pair.level.rank() >= 1
            && withinDistance(pair.id.human(), pair.id.bot(), settings.proximityRadius());
    var auraChanged = false;
    if (inProximity != pair.auraActive) {
      pair.auraActive = inProximity;
      auraChanged = true;
      events.add(
          new BondLiveEvent.AuraChanged(
              pair.id.human(), pair.id.bot(), pair.id.personalityId(), pair.level, inProximity));
    }
    updateStandTimer(pair, bothAlive, tick);
    return auraChanged;
  }

  private void updateStandTimer(PairState pair, boolean bothAlive, long tick) {
    if (pair.currentStandKills <= 0) {
      return;
    }
    if (!bothAlive || tick - pair.lastStandKillTick > settings.standDecayTicks()) {
      sealStand(pair);
      return;
    }
    if (withinDistance(pair.id.human(), pair.id.bot(), settings.standRadius())) {
      pair.separatedSinceTick = -1L;
    } else if (pair.separatedSinceTick < 0L) {
      pair.separatedSinceTick = tick;
    } else if (tick - pair.separatedSinceTick >= SEPARATION_GRACE_TICKS) {
      sealStand(pair);
    }
  }

  private boolean handlePartnerDeath(PairState pair, List<BondLiveEvent> events) {
    sealStand(pair);
    if (!pair.auraActive) {
      return false;
    }
    pair.auraActive = false;
    events.add(
        new BondLiveEvent.AuraChanged(
            pair.id.human(), pair.id.bot(), pair.id.personalityId(), pair.level, false));
    return true;
  }

  private boolean isEnemyKillByPair(PairState pair, UUID victim, UUID killer) {
    if (!killer.equals(pair.id.human()) && !killer.equals(pair.id.bot())) {
      return false;
    }
    var victimTeam = teams.get(victim);
    return victimTeam != null && !victimTeam.equals(pair.id.humanTeam());
  }

  private void handleEnemyKill(PairState pair, KillContext kill, List<BondLiveEvent> events) {
    checkSharedKill(pair, kill, events);
    checkClutchSave(pair, kill, events);
  }

  private void checkSharedKill(PairState pair, KillContext kill, List<BondLiveEvent> events) {
    if (!isAlive(pair.id.human()) || !isAlive(pair.id.bot())) {
      return;
    }
    var closeEnough = withinDistance(pair.id.human(), pair.id.bot(), settings.standRadius());
    var assisted = bothDamagedRecently(kill.victim(), pair.id.human(), pair.id.bot(), kill.tick());
    if (!closeEnough && !assisted) {
      return;
    }
    pair.sharedKills++;
    pair.currentStandKills++;
    pair.bestStandKills = Math.max(pair.bestStandKills, pair.currentStandKills);
    pair.lastStandKillTick = kill.tick();
    pair.separatedSinceTick = -1L;
    if (livingTeamCount(pair.id.humanTeam()) <= CLUTCH_TEAM_SIZE_THRESHOLD) {
      pair.clutchMomentOccurred = true;
    }
    emitStandProgress(pair, kill.now(), events);
    if (pair.level.sharedKillBurst()
        && withinDistance(pair.id.human(), pair.id.bot(), settings.proximityRadius())) {
      events.add(
          new BondLiveEvent.SharedKill(
              pair.id.human(), pair.id.bot(), pair.id.personalityId(), kill.victim(), pair.level));
    }
  }

  private void emitStandProgress(PairState pair, Instant now, List<BondLiveEvent> events) {
    var count = pair.currentStandKills;
    if (count == 4 || count == 7 || count == 10) {
      events.add(
          new BondLiveEvent.StandMilestone(
              pair.id.human(), pair.id.bot(), pair.id.personalityId(), count, mapId));
    }
    if (count >= 4) {
      pair.memories.add(
          buildMemory(pair.id, new MemorySpec(BondMemory.Kind.LAST_STAND, count, "", now)));
    }
  }

  private void checkClutchSave(PairState pair, KillContext kill, List<BondLiveEvent> events) {
    var botSavedHuman = kill.killer().equals(pair.id.bot());
    var saved = botSavedHuman ? pair.id.human() : pair.id.bot();
    if (!isAlive(saved) || !withinDistance(kill.killer(), saved, CLUTCH_SAVE_RADIUS)) {
      return;
    }
    var mark = latestDamage(saved, kill.victim());
    if (mark == null || kill.tick() - mark.tick() > settings.saveWindowTicks()) {
      return;
    }
    var remainingHp = currentHealth(saved, mark.healthAfter());
    if (remainingHp > settings.saveHealthThreshold()) {
      return;
    }
    pair.clutchSaves++;
    var hpDetail = Math.max(1, (int) Math.round(remainingHp));
    var roleTag = botSavedHuman ? "BOT_SAVED" : "HUMAN_SAVED";
    pair.memories.add(
        buildMemory(
            pair.id, new MemorySpec(BondMemory.Kind.CLUTCH_SAVE, hpDetail, roleTag, kill.now())));
    events.add(
        new BondLiveEvent.ClutchSave(
            kill.killer(),
            saved,
            pair.id.human(),
            pair.id.bot(),
            pair.id.personalityId(),
            botSavedHuman,
            kill.victim(),
            remainingHp,
            pair.level));
  }

  private void checkRivalKills(KillContext kill, List<BondLiveEvent> events) {
    for (var rival : rivalPairs) {
      var botKilledHuman =
          kill.killer().equals(rival.id.bot()) && kill.victim().equals(rival.id.human());
      var humanKilledBot =
          kill.killer().equals(rival.id.human()) && kill.victim().equals(rival.id.bot());
      if (!botKilledHuman && !humanKilledBot) {
        continue;
      }
      rival.rivalKills++;
      var roleTag = botKilledHuman ? "BOT_WON" : "HUMAN_WON";
      var memory =
          buildMemory(
              rival.id,
              new MemorySpec(BondMemory.Kind.RIVAL_DUEL, rival.rivalKills, roleTag, kill.now()));
      rival.memories.add(memory);
      events.add(
          new BondLiveEvent.RivalKill(
              kill.killer(),
              kill.victim(),
              rival.id.human(),
              rival.id.bot(),
              rival.id.personalityId(),
              botKilledHuman,
              rival.level,
              Optional.of(memory)));
    }
  }

  private boolean qualifiesForCoObjective(PairState pair, ObjectiveWork work) {
    if (work.contributors().contains(pair.id.human())
        && work.contributors().contains(pair.id.bot())) {
      return true;
    }
    if (work.actor().equals(pair.id.human())) {
      return isAlive(pair.id.bot())
          && withinDistance(pair.id.human(), pair.id.bot(), CO_OBJECTIVE_RADIUS);
    }
    if (work.actor().equals(pair.id.bot())) {
      return isAlive(pair.id.human())
          && withinDistance(pair.id.human(), pair.id.bot(), CO_OBJECTIVE_RADIUS);
    }
    return false;
  }

  private void rebuildAuras() {
    activeAuras.clear();
    for (var pair : alliedPairs) {
      if (!pair.auraActive) {
        continue;
      }
      registerBestAura(
          pair.id.human(), new ActiveAura(pair.id.bot(), pair.id.personalityId(), pair.level));
      registerBestAura(
          pair.id.bot(), new ActiveAura(pair.id.human(), pair.id.personalityId(), pair.level));
    }
  }

  private void registerBestAura(UUID combatant, ActiveAura candidate) {
    var existing = activeAuras.get(combatant);
    if (existing == null || isStrongerAura(candidate, existing)) {
      activeAuras.put(combatant, candidate);
    }
  }

  private static boolean isStrongerAura(ActiveAura candidate, ActiveAura existing) {
    if (candidate.level().rank() != existing.level().rank()) {
      return candidate.level().rank() > existing.level().rank();
    }
    return candidate.personalityId().compareTo(existing.personalityId()) < 0;
  }

  private static void sealStand(PairState pair) {
    if (pair.currentStandKills > 0) {
      pair.bestStandKills = Math.max(pair.bestStandKills, pair.currentStandKills);
      pair.currentStandKills = 0;
      pair.lastStandKillTick = -1L;
      pair.separatedSinceTick = -1L;
    }
  }

  private void markDead(UUID victim, long tick) {
    var state = combatants.get(victim);
    if (state != null) {
      state.alive = false;
      state.health = 0.0;
      state.lastUpdatedTick = tick;
    } else {
      combatants.put(victim, new CombatantState(Vec3.ZERO, 0.0, false, tick));
    }
  }

  private boolean isAlive(UUID combatant) {
    var state = combatants.get(combatant);
    return state == null || state.alive;
  }

  private double currentHealth(UUID combatant, double fallback) {
    var state = combatants.get(combatant);
    return state == null ? fallback : state.health;
  }

  private boolean withinDistance(UUID first, UUID second, double radius) {
    var stateA = combatants.get(first);
    var stateB = combatants.get(second);
    if (stateA == null || stateB == null) {
      return false;
    }
    return stateA.pos.distanceSquared(stateB.pos) <= radius * radius;
  }

  private boolean bothDamagedRecently(UUID victim, UUID first, UUID second, long tick) {
    var marks = recentDamage.get(victim);
    if (marks == null) {
      return false;
    }
    var markA = marks.get(first);
    var markB = marks.get(second);
    if (markA == null || markB == null) {
      return false;
    }
    var window = settings.assistWindowTicks();
    return tick - markA.tick() <= window && tick - markB.tick() <= window;
  }

  private @Nullable DamageMark latestDamage(UUID victim, UUID attacker) {
    var marks = recentDamage.get(victim);
    return marks == null ? null : marks.get(attacker);
  }

  private int livingTeamCount(TeamId team) {
    var count = 0;
    for (var entry : teams.entrySet()) {
      if (entry.getValue().equals(team) && isAlive(entry.getKey())) {
        count++;
      }
    }
    return count;
  }

  private BondMemory buildMemory(PairIdentity identity, MemorySpec spec) {
    return new BondMemory(
        BondMemory.idFor(identity.human(), identity.personalityId(), spec.kind(), mapId),
        identity.human(),
        identity.personalityId(),
        spec.kind(),
        BondMemory.salienceOf(spec.kind(), spec.detailCount(), spec.roleTag()),
        mapId,
        spec.detailCount(),
        spec.roleTag(),
        spec.now());
  }
}
