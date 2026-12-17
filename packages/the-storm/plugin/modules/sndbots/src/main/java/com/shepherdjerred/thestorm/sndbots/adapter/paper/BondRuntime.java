package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.snd.app.BotBondView;
import com.shepherdjerred.thestorm.snd.app.CombatModifiers;
import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.sndbots.app.BondCache;
import com.shepherdjerred.thestorm.sndbots.app.BondStore;
import com.shepherdjerred.thestorm.sndbots.app.BondingGate;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondLevers;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondLiveEvent;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondMilestone;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondRecord;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondSettings;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondTracker;
import com.shepherdjerred.thestorm.sndbots.domain.chat.BondLines;
import com.shepherdjerred.thestorm.sndbots.domain.chat.ChatMoment;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Particle;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Main-thread coordinator for durable human-bot bonding: manages the live match's {@link
 * BondTracker}, polls the managed bonding flag off the main thread, provides {@link
 * CombatModifiers} and {@link BotBondView} to {@code rwf}, applies vanilla proximity bursts and bot
 * AI lever boosts, emits bond chat moments, and settles updated records into {@link BondCache} and
 * {@link BondStore}. Main thread only.
 */
public final class BondRuntime implements CombatModifiers, BotBondView {

  private static final String LABEL = "BOND";
  private static final int TICK_STRIDE = 10;
  private static final int SHARED_KILL_SPEED_TICKS = 60;
  private static final int SHARED_KILL_REGEN_TICKS = 40;
  private static final int CLUTCH_SAVE_ABSORPTION_TICKS = 120;
  private static final double CLUTCH_SAVE_HEAL = 2.0;
  private static final Duration AURA_NOTICE_COOLDOWN = Duration.ofSeconds(20);
  private static final int MAX_START_REUNIONS = 2;

  private final Parts parts;
  private final Set<UUID> lobbyReunited = new HashSet<>();
  private final Map<String, Set<UUID>> bombClickers = new HashMap<>();
  private final Map<BondTracker.PairKey, Instant> lastAuraNotice = new HashMap<>();

  private Optional<BotChat> chat = Optional.empty();
  private @Nullable Cancellable flagClock;
  private @Nullable BondTracker tracker;
  private @Nullable UUID activeMatchId;
  private String activeMapId = "";
  private long lastTick;
  private boolean enabled;
  private boolean checking;
  private boolean closed;

  /**
   * Dependencies required by {@link BondRuntime}.
   *
   * @param configEnabled whether {@code bonding.enabled} is true in {@code sndbots.yml}
   * @param settings pure bonding thresholds and caps
   * @param flagRefresh how often the managed flag is re-evaluated
   * @param gate the managed feature flag gate
   * @param cache thread-safe in-memory bond cache
   * @param store async SQLite bond store
   * @param catalog all bot personalities
   * @param roster live drafted bots and entities
   * @param loop think loop receiving buddy-slot affinities
   * @param scheduler main-thread scheduler
   * @param time server clock
   * @param logger module logger
   * @param actionBars shared action bar
   */
  public record Parts(
      boolean configEnabled,
      BondSettings settings,
      Duration flagRefresh,
      BondingGate gate,
      BondCache cache,
      BondStore store,
      PersonalityCatalog catalog,
      Roster roster,
      ThinkLoop loop,
      Scheduler scheduler,
      InstantSource time,
      ComponentLogger logger,
      ActionBarChannel actionBars) {}

  public BondRuntime(Parts parts) {
    this.parts = parts;
    this.enabled = parts.configEnabled();
  }

  /** Connects optional bot chat so bond reunions and live moments speak in character. */
  public void communication(BotChat botChat) {
    this.chat = Optional.of(botChat);
  }

  /** Begins periodic async evaluation of the managed bonding flag. */
  public void start() {
    if (!parts.configEnabled()) {
      enabled = false;
      return;
    }
    refreshFlag();
    flagClock =
        parts
            .scheduler()
            .repeatOnMainThread(parts.flagRefresh(), parts.flagRefresh(), this::refreshFlag);
  }

  /** Stops flag polling, clears live state and closes the gate. */
  public void close() {
    closed = true;
    var timer = flagClock;
    if (timer != null) {
      timer.cancel();
      flagClock = null;
    }
    tracker = null;
    activeMatchId = null;
    lobbyReunited.clear();
    bombClickers.clear();
    lastAuraNotice.clear();
    parts.gate().close();
  }

  /** Whether bonding is currently enabled by config and the managed flag. */
  public boolean active() {
    return parts.configEnabled() && enabled && !closed;
  }

  /** Weighted returning-face draft map for {@code humans} in the lobby. */
  public Map<String, Double> returningWeights(Collection<UUID> humans) {
    return active() ? parts.cache().returningWeights(humans) : Map.of();
  }

  /** Maximum returning-face slots configured for the draft director. */
  public int maxReturningSlots() {
    return active() ? parts.settings().maxReturningSlots() : 0;
  }

  /** Live bonded bot UUIDs for {@code human}, for {@link BotChat#bondedBots}. */
  public Set<UUID> bondedBotsForHuman(UUID human) {
    if (!active()) {
      return Set.of();
    }
    var ids = new HashSet<UUID>();
    for (var bot : parts.roster().live()) {
      parts
          .cache()
          .bond(human, bot.personalityId())
          .filter(record -> record.level().rank() >= 1)
          .ifPresent(ignored -> ids.add(bot.uuid()));
    }
    return Set.copyOf(ids);
  }

  /** Emits a lobby reunion greeting when a bonded bot walks into a lobby with its human. */
  public void onLobbyJoined(UUID botUuid, MatchState after) {
    if (!active() || parts.roster().harness().controlled(after.matchId())) {
      return;
    }
    if (after.phase() != MatchState.Phase.LOBBY && after.phase() != MatchState.Phase.COUNTDOWN) {
      return;
    }
    var bot = parts.roster().bot(botUuid);
    if (bot.isEmpty() || lobbyReunited.contains(botUuid)) {
      return;
    }
    var mapId = after.mapId().orElse("the arena");
    for (var fighter : after.combatants()) {
      if (fighter.bot()) {
        continue;
      }
      var bond =
          parts
              .cache()
              .bond(fighter.uuid(), bot.orElseThrow().personalityId())
              .filter(record -> record.level().rank() >= 1);
      if (bond.isPresent()) {
        lobbyReunited.add(botUuid);
        var record = bond.orElseThrow();
        emitChat(
            new ChatMoment.BondReunion(
                botUuid, fighter.uuid(), true, mapId, record.level(), record.headlineMemory()));
        return;
      }
    }
  }

  /**
   * Initializes per-match bond tracking, buddy-slot affinities and match-start reunions; under the
   * no-human-helpers cheat ({@code helpersOff}) the match has none of them, so bonded bots give no
   * lever boost and no perks.
   */
  public void beginMatch(MatchState after, IdMap ids, boolean helpersOff) {
    tracker = null;
    activeMatchId = null;
    bombClickers.clear();
    lastAuraNotice.clear();
    lastTick = 0;
    if (!active() || helpersOff || parts.roster().harness().controlled(after.matchId())) {
      parts.loop().buddyAffinities(Map.of());
      lobbyReunited.clear();
      return;
    }
    var mapId = after.mapId().orElse("arena");
    var botPersonalities = new HashMap<UUID, String>();
    var teams = new HashMap<UUID, TeamId>();
    var humans = new ArrayList<UUID>();
    for (var fighter : after.combatants()) {
      if (fighter.team().isEmpty()) {
        continue;
      }
      var team = IdMap.team(fighter.team().orElseThrow());
      teams.put(fighter.uuid(), team);
      if (fighter.bot()) {
        parts
            .roster()
            .bot(fighter.uuid())
            .ifPresent(body -> botPersonalities.put(fighter.uuid(), body.personalityId()));
      } else {
        humans.add(fighter.uuid());
      }
    }
    if (humans.isEmpty() || botPersonalities.isEmpty()) {
      parts.loop().buddyAffinities(Map.of());
      lobbyReunited.clear();
      return;
    }
    var existing = parts.cache().snapshotFor(humans);
    activeMatchId = after.matchId();
    activeMapId = mapId;
    tracker =
        new BondTracker(
            new BondTracker.Setup(mapId, parts.settings(), botPersonalities, teams, existing, 0L));
    publishBuddyAffinities(humans, botPersonalities, teams, ids);
    emitStartReunions(humans, botPersonalities, teams);
    lobbyReunited.clear();
  }

  /** Advances proximity auras and stand decay every {@link #TICK_STRIDE} ticks. */
  public void onTick(WorldSnapshot snapshot, IdMap ids) {
    lastTick = snapshot.tick();
    var current = tracker;
    if (current == null || !active() || snapshot.tick() % TICK_STRIDE != 0) {
      return;
    }
    var combatantToUuid = new HashMap<CombatantId, UUID>();
    for (var combatant : snapshot.combatants()) {
      ids.uuid(combatant.id()).ifPresent(uuid -> combatantToUuid.put(combatant.id(), uuid));
    }
    handleEvents(current.onTick(snapshot, combatantToUuid));
  }

  /** Records combat damage for assist and clutch-save detection. */
  public void onDamaged(UUID victim, Optional<UUID> attacker) {
    var current = tracker;
    if (current == null || !active()) {
      return;
    }
    var healthAfter = parts.roster().anyEntity(victim).map(Player::getHealth).orElse(20.0);
    current.onDamaged(victim, attacker, healthAfter, lastTick);
  }

  /** Records combat deaths to drive stands, shared kills, clutch saves and rival duels. */
  public void onDied(UUID victim, Optional<UUID> killer) {
    var current = tracker;
    if (current == null || !active()) {
      return;
    }
    handleEvents(current.onDied(victim, killer, lastTick, parts.time().instant()));
  }

  /** Tracks who clicked each bomb so co-objectives credit all contributors. */
  public void onBombClicked(UUID actor, String bombId) {
    if (tracker == null || !active()) {
      return;
    }
    bombClickers.computeIfAbsent(bombId, ignored -> new HashSet<>()).add(actor);
  }

  /** Records a completed plant or defuse against nearby or co-working bonded partners. */
  public void onObjectiveCompleted(UUID actor, boolean armed, MatchState after) {
    var current = tracker;
    if (current == null || !active()) {
      return;
    }
    var bomb = nearestRelevantBomb(actor, armed, after);
    if (bomb.isEmpty()) {
      return;
    }
    var target = bomb.orElseThrow();
    var contributors = new HashSet<>(bombClickers.getOrDefault(target.id(), Set.of()));
    contributors.add(actor);
    var work =
        new BondTracker.ObjectiveWork(
            actor, target.id(), armed, target.nuke(), Set.copyOf(contributors));
    handleEvents(current.onObjective(work, lastTick, parts.time().instant()));
    bombClickers.remove(target.id());
  }

  /** Settles match bonds, persists changes asynchronously, and notifies humans of milestones. */
  public void endMatch(MatchState after, boolean settle) {
    var current = tracker;
    var matchId = activeMatchId;
    var mapId = activeMapId;
    tracker = null;
    activeMatchId = null;
    bombClickers.clear();
    lastAuraNotice.clear();
    lobbyReunited.clear();
    parts.loop().buddyAffinities(Map.of());
    if (current == null || !settle || !active()) {
      return;
    }
    if (matchId != null && parts.roster().harness().controlled(matchId)) {
      return;
    }
    var now = parts.time().instant();
    var deltas = current.finish(after.winner().map(IdMap::team), now);
    if (deltas.isEmpty()) {
      return;
    }
    var updated = new ArrayList<BondRecord>();
    var botByPersonality = new HashMap<String, UUID>();
    for (var bot : parts.roster().live()) {
      botByPersonality.put(bot.personalityId(), bot.uuid());
    }
    for (var delta : deltas) {
      var existing =
          parts
              .cache()
              .bond(delta.playerUuid(), delta.personalityId())
              .orElseGet(() -> BondRecord.fresh(delta.playerUuid(), delta.personalityId(), now));
      var outcome = existing.settle(delta, now, parts.settings().maxMemoriesPerPair());
      updated.add(outcome.updated());
      notifySettlement(outcome, botByPersonality.get(delta.personalityId()), mapId);
    }
    parts.cache().put(updated);
    var _ =
        parts
            .store()
            .save(updated)
            .whenComplete((ignored, failure) -> {
              if (failure != null) {
                parts.logger().error("sndbots: could not save bond records", failure);
              }
            });
  }

  /** Returns proximity-boosted levers for {@code botUuid} when fighting beside a bonded human. */
  public Levers effectiveLevers(UUID botUuid, Levers base) {
    var current = tracker;
    if (current == null || !active()) {
      return base;
    }
    return current
        .activeAura(botUuid)
        .map(aura -> BondLevers.boosted(base, aura.level()))
        .orElse(base);
  }

  /** Diagnostic lines for {@code /sndbots debug bonds}. */
  public List<String> debugLines() {
    var lines = new ArrayList<String>();
    lines.add(
        String.format(
            Locale.ROOT,
            "bonding %s (config %s, flag %s); cached records %d",
            active() ? "active" : "inactive",
            parts.configEnabled() ? "on" : "off",
            enabled ? "on" : "off",
            parts.cache().size()));
    var current = tracker;
    if (current == null) {
      lines.add("no active match bond tracker");
      return List.copyOf(lines);
    }
    var stands = current.activeStandKills();
    lines.add(
        String.format(
            Locale.ROOT,
            "active match %s on %s; active stands %d",
            activeMatchId,
            activeMapId,
            stands.size()));
    for (var bot : parts.roster().live()) {
      current
          .activeAura(bot.uuid())
          .ifPresent(aura ->
              lines.add(
                  String.format(
                      Locale.ROOT,
                      "%s (%s): aura %s (Lv %d, dmg %.2f, fuse +%ds)",
                      bot.name(),
                      bot.personalityId(),
                      aura.level().title(),
                      aura.level().rank(),
                      aura.level().incomingDamageMultiplier(),
                      aura.level().bonusFuseSeconds())));
    }
    return List.copyOf(lines);
  }

  // ---- rwf.app.CombatModifiers ----------------------------------------------------------------

  @Override
  public double incomingDamageMultiplier(UUID victim) {
    var current = tracker;
    if (current == null || !active()) {
      return 1.0;
    }
    return current
        .activeAura(victim)
        .map(aura -> aura.level().incomingDamageMultiplier())
        .orElse(1.0);
  }

  @Override
  public int bonusFuseSeconds(UUID combatant, String bombId) {
    var current = tracker;
    if (current == null || !active()) {
      return 0;
    }
    return current.activeFuseBonus(combatant);
  }

  // ---- rwf.app.BotBondView --------------------------------------------------------------------

  @Override
  public List<Summary> bondsOf(UUID player, int limit) {
    if (limit <= 0) {
      return List.of();
    }
    return parts.cache().bondsOf(player).stream()
        .filter(record -> record.points() > 0 || record.level().rank() >= 1)
        .limit(limit)
        .map(this::toSummary)
        .toList();
  }

  @Override
  public Optional<Detail> detail(UUID player, String botNameOrId) {
    var query = botNameOrId.trim().toLowerCase(Locale.ROOT);
    if (query.isEmpty()) {
      return Optional.empty();
    }
    for (var record : parts.cache().bondsOf(player)) {
      var personality = parts.catalog().byId(record.personalityId());
      var matchesId = record.personalityId().toLowerCase(Locale.ROOT).equals(query);
      var matchesName =
          personality.map(p -> p.name().toLowerCase(Locale.ROOT).equals(query)).orElse(false);
      if (matchesId || matchesName) {
        return Optional.of(toDetail(record, personality));
      }
    }
    return Optional.empty();
  }

  @Override
  public List<String> bondedBotNames(UUID player) {
    return parts.cache().bondsOf(player).stream()
        .filter(record -> record.points() > 0 || record.level().rank() >= 1)
        .map(record ->
            parts
                .catalog()
                .byId(record.personalityId())
                .map(Personality::name)
                .orElseGet(record::personalityId))
        .toList();
  }

  // ---- internals ------------------------------------------------------------------------------

  private void publishBuddyAffinities(
      List<UUID> humans, Map<UUID, String> botPersonalities, Map<UUID, TeamId> teams, IdMap ids) {
    var affinities = new HashMap<CombatantId, Map<CombatantId, Double>>();
    for (var botEntry : botPersonalities.entrySet()) {
      var botUuid = botEntry.getKey();
      var botTeam = teams.get(botUuid);
      var botCid = ids.known(botUuid);
      if (botTeam == null || botCid.isEmpty()) {
        continue;
      }
      var perHuman = new HashMap<CombatantId, Double>();
      for (var humanUuid : humans) {
        if (!botTeam.equals(teams.get(humanUuid))) {
          continue;
        }
        var bonus =
            parts
                .cache()
                .bond(humanUuid, botEntry.getValue())
                .map(record -> record.level().buddySlotBonus())
                .orElse(0.0);
        if (bonus > 0.0) {
          perHuman.put(ids.combatant(humanUuid), bonus);
        }
      }
      if (!perHuman.isEmpty()) {
        affinities.put(botCid.orElseThrow(), Map.copyOf(perHuman));
      }
    }
    parts.loop().buddyAffinities(affinities);
  }

  private record ReunionCandidate(
      UUID bot, UUID human, boolean sameTeam, BondRecord record, boolean alreadyLobbyGreeted) {}

  private void emitStartReunions(
      List<UUID> humans, Map<UUID, String> botPersonalities, Map<UUID, TeamId> teams) {
    var candidates = collectReunionCandidates(humans, botPersonalities, teams);
    candidates.sort(
        Comparator.comparing(ReunionCandidate::alreadyLobbyGreeted)
            .thenComparing(ReunionCandidate::sameTeam)
            .thenComparingInt(candidate -> -candidate.record().points()));
    var emitted = 0;
    var usedBots = new HashSet<UUID>();
    for (var candidate : candidates) {
      if (emitted >= MAX_START_REUNIONS) {
        break;
      }
      if ((candidate.sameTeam() && candidate.alreadyLobbyGreeted())
          || !usedBots.add(candidate.bot())) {
        continue;
      }
      emitChat(
          new ChatMoment.BondReunion(
              candidate.bot(),
              candidate.human(),
              candidate.sameTeam(),
              activeMapId,
              candidate.record().level(),
              candidate.record().headlineMemory()));
      emitted++;
    }
  }

  private List<ReunionCandidate> collectReunionCandidates(
      List<UUID> humans, Map<UUID, String> botPersonalities, Map<UUID, TeamId> teams) {
    var candidates = new ArrayList<ReunionCandidate>();
    for (var botEntry : botPersonalities.entrySet()) {
      var botTeam = teams.get(botEntry.getKey());
      if (botTeam == null) {
        continue;
      }
      for (var humanUuid : humans) {
        var humanTeam = teams.get(humanUuid);
        if (humanTeam == null) {
          continue;
        }
        var sameTeam = botTeam.equals(humanTeam);
        parts
            .cache()
            .bond(humanUuid, botEntry.getValue())
            .filter(record -> record.level().rank() >= 1)
            .ifPresent(record ->
                candidates.add(
                    new ReunionCandidate(
                        botEntry.getKey(),
                        humanUuid,
                        sameTeam,
                        record,
                        lobbyReunited.contains(botEntry.getKey()))));
      }
    }
    return candidates;
  }

  private void handleEvents(List<BondLiveEvent> events) {
    for (var event : events) {
      switch (event) {
        case BondLiveEvent.StandMilestone stand -> onStandMilestone(stand);
        case BondLiveEvent.ClutchSave save -> onClutchSave(save);
        case BondLiveEvent.SharedKill shared -> onSharedKill(shared);
        case BondLiveEvent.CoObjective objective -> onCoObjective(objective);
        case BondLiveEvent.RivalKill rival -> onRivalKill(rival);
        case BondLiveEvent.AuraChanged aura -> onAuraChanged(aura);
      }
    }
  }

  private void onStandMilestone(BondLiveEvent.StandMilestone stand) {
    var level =
        parts
            .cache()
            .bond(stand.human(), stand.personalityId())
            .map(BondRecord::level)
            .orElse(BondLevel.STRANGER);
    emitChat(
        new ChatMoment.BondEvent(
            stand.bot(),
            stand.human(),
            BondLines.Kind.SHARED_HOLD,
            stand.enemyCount(),
            stand.mapId(),
            level,
            Optional.empty()));
    parts
        .roster()
        .anyEntity(stand.human())
        .ifPresent(player -> {
          var botName = displayName(stand.personalityId());
          parts
              .actionBars()
              .show(
                  player,
                  Source.BOT,
                  Component.text(
                      "✦ You and "
                          + botName
                          + " held off "
                          + stand.enemyCount()
                          + " enemies together!",
                      NamedTextColor.GOLD));
        });
  }

  private void onClutchSave(BondLiveEvent.ClutchSave save) {
    if (save.bondLevel().clutchSaveBurst()) {
      parts
          .roster()
          .anyEntity(save.saved())
          .ifPresent(entity -> {
            entity.addPotionEffect(
                new PotionEffect(
                    PotionEffectType.ABSORPTION, CLUTCH_SAVE_ABSORPTION_TICKS, 0, true, false));
            healEntity(entity, CLUTCH_SAVE_HEAL);
          });
    }
    if (save.bondLevel().rank() >= 1) {
      var kind =
          save.botSavedHuman()
              ? BondLines.Kind.CLUTCH_SAVE_BOT_SAVED_HUMAN
              : BondLines.Kind.CLUTCH_SAVE_HUMAN_SAVED_BOT;
      emitChat(
          new ChatMoment.BondEvent(
              save.bot(),
              save.human(),
              kind,
              Math.max(1, (int) Math.round(save.remainingHp() / 2.0)),
              activeMapId,
              save.bondLevel(),
              Optional.empty()));
    } else {
      emitChat(new ChatMoment.TeammateSaved(save.saver(), save.saved()));
    }
  }

  private void onSharedKill(BondLiveEvent.SharedKill shared) {
    if (!shared.bondLevel().sharedKillBurst()) {
      return;
    }
    applySharedKillBurst(shared.human());
    applySharedKillBurst(shared.bot());
  }

  private void applySharedKillBurst(UUID uuid) {
    parts
        .roster()
        .anyEntity(uuid)
        .ifPresent(entity -> {
          entity.addPotionEffect(
              new PotionEffect(PotionEffectType.SPEED, SHARED_KILL_SPEED_TICKS, 0, true, false));
          entity.addPotionEffect(
              new PotionEffect(
                  PotionEffectType.REGENERATION, SHARED_KILL_REGEN_TICKS, 0, true, false));
        });
  }

  private void onCoObjective(BondLiveEvent.CoObjective objective) {
    var record = parts.cache().bond(objective.human(), objective.personalityId());
    if (record.isEmpty() || record.orElseThrow().level().rank() < 1) {
      return;
    }
    emitChat(
        new ChatMoment.BondEvent(
            objective.bot(),
            objective.human(),
            BondLines.Kind.CO_OBJECTIVE,
            1,
            activeMapId,
            record.orElseThrow().level(),
            record.orElseThrow().headlineMemory()));
  }

  private void onRivalKill(BondLiveEvent.RivalKill rival) {
    var kind = rival.botKilledHuman() ? BondLines.Kind.RIVAL_KILL : BondLines.Kind.RIVAL_DEATH;
    emitChat(
        new ChatMoment.BondEvent(
            rival.bot(), rival.human(), kind, 1, activeMapId, rival.bondLevel(), rival.memory()));
  }

  private void onAuraChanged(BondLiveEvent.AuraChanged aura) {
    if (!aura.entered() || aura.level().rank() < 2) {
      return;
    }
    var key = new BondTracker.PairKey(aura.human(), aura.personalityId());
    var now = parts.time().instant();
    var previous = lastAuraNotice.get(key);
    if (previous != null && now.isBefore(previous.plus(AURA_NOTICE_COOLDOWN))) {
      return;
    }
    lastAuraNotice.put(key, now);
    parts
        .roster()
        .anyEntity(aura.human())
        .ifPresent(player -> {
          var botName = displayName(aura.personalityId());
          parts
              .actionBars()
              .show(
                  player,
                  Source.BOT,
                  Component.text(
                      "✦ " + aura.level().title() + " synergy active with " + botName,
                      NamedTextColor.AQUA));
          if (aura.level().rank() >= 4) {
            player
                .getWorld()
                .spawnParticle(
                    Particle.HAPPY_VILLAGER,
                    Places.at(player).add(0, 1.2, 0),
                    4,
                    0.35,
                    0.35,
                    0.35,
                    0.0);
          }
        });
  }

  private void notifySettlement(
      BondRecord.Settlement outcome, @Nullable UUID botUuid, String mapId) {
    var record = outcome.updated();
    var leveledUp = outcome.leveledUpTo().isPresent();
    var unlocked = !outcome.newlyUnlocked().isEmpty();
    var memories = !outcome.newlyFormedMemories().isEmpty();
    if (!leveledUp && !unlocked && !memories) {
      return;
    }
    var botName = displayName(record.personalityId());
    parts
        .roster()
        .anyEntity(record.playerUuid())
        .ifPresent(player -> {
          if (leveledUp) {
            var reached = outcome.leveledUpTo().orElseThrow();
            player.sendMessage(
                HouseStyle.info(
                    LABEL,
                    Component.text(
                        "Bond with "
                            + botName
                            + " reached Lv "
                            + reached.rank()
                            + " ("
                            + reached.title()
                            + ")! Use /snd bonds "
                            + botName
                            + " to inspect perks.")));
          }
          for (var milestone : outcome.newlyUnlocked()) {
            player.sendMessage(
                HouseStyle.info(
                    LABEL,
                    Component.text(
                        "Milestone unlocked with " + botName + ": " + milestone.title())));
          }
          for (var memory : outcome.newlyFormedMemories()) {
            player.sendMessage(
                HouseStyle.info(
                    LABEL, Component.text(botName + " formed a memory: " + memory.describe())));
          }
        });
    if (botUuid == null) {
      return;
    }
    if (leveledUp) {
      emitChat(
          new ChatMoment.BondEvent(
              botUuid,
              record.playerUuid(),
              BondLines.Kind.LEVEL_UP,
              outcome.leveledUpTo().orElseThrow().rank(),
              mapId,
              record.level(),
              record.headlineMemory()));
    } else if (memories) {
      var top = outcome.newlyFormedMemories().getFirst();
      emitChat(
          new ChatMoment.BondEvent(
              botUuid,
              record.playerUuid(),
              BondLines.Kind.MEMORY_FORMED,
              top.detailCount(),
              top.mapId(),
              record.level(),
              Optional.of(top)));
    }
  }

  private Optional<MatchState.Bomb> nearestRelevantBomb(
      UUID actor, boolean armed, MatchState after) {
    var entity = parts.roster().anyEntity(actor);
    return after.bombs().stream()
        .filter(bomb -> !(bomb.status() instanceof MatchState.Status.Destroyed))
        .filter(bomb ->
            armed
                ? bomb.status() instanceof MatchState.Status.Armed
                : !(bomb.status() instanceof MatchState.Status.Armed))
        .min(Comparator.comparingDouble(bomb -> bombDistanceSq(entity, bomb)));
  }

  private static double bombDistanceSq(Optional<Player> entity, MatchState.Bomb bomb) {
    if (entity.isEmpty()) {
      return 0.0;
    }
    var loc = Places.at(entity.orElseThrow());
    var dx = loc.getX() - (bomb.x() + 0.5);
    var dy = loc.getY() - (bomb.y() + 0.5);
    var dz = loc.getZ() - (bomb.z() + 0.5);
    return dx * dx + dy * dy + dz * dz;
  }

  private void emitChat(ChatMoment moment) {
    chat.ifPresent(talk -> talk.moment(moment));
  }

  private static void healEntity(Player entity, double amount) {
    var attr = entity.getAttribute(Attribute.MAX_HEALTH);
    var max = attr == null ? 20.0 : attr.getValue();
    entity.setHealth(Math.min(max, entity.getHealth() + amount));
  }

  private void refreshFlag() {
    if (checking || closed || !parts.configEnabled()) {
      return;
    }
    checking = true;
    var _ =
        parts
            .gate()
            .enabled()
            .whenCompleteAsync(
                (value, failure) -> {
                  checking = false;
                  if (closed) {
                    return;
                  }
                  if (failure != null) {
                    parts
                        .logger()
                        .warn("sndbots: bonding flag check failed; keeping {}", enabled, failure);
                  } else if (value != null) {
                    enabled = value;
                  }
                },
                parts.scheduler().mainThread());
  }

  private String displayName(String personalityId) {
    return parts.catalog().byId(personalityId).map(Personality::name).orElse(personalityId);
  }

  private Summary toSummary(BondRecord record) {
    var personality = parts.catalog().byId(record.personalityId());
    var name = personality.map(Personality::name).orElseGet(record::personalityId);
    var archetype =
        personality.map(p -> p.archetype().name().toLowerCase(Locale.ROOT)).orElse("unknown");
    var nextPoints = record.level().next().map(BondLevel::minPoints).orElseGet(record::points);
    var milestones = record.milestones().stream().map(BondMilestone::title).sorted().toList();
    return new Summary(
        record.personalityId(),
        name,
        archetype,
        record.level().rank(),
        record.level().title(),
        record.points(),
        nextPoints,
        record.matchesTogether(),
        record.matchesAgainst(),
        record.sharedKills(),
        record.bestStandKills(),
        record.clutchSaves(),
        record.coObjectives(),
        record.clutchWins(),
        milestones,
        record.headlineMemory().map(BondMemory::describe));
  }

  private Detail toDetail(BondRecord record, Optional<Personality> personality) {
    var summary = toSummary(record);
    var bio = personality.map(Personality::bio).orElse("");
    var missing =
        Arrays.stream(BondMilestone.values())
            .filter(milestone -> !record.milestones().contains(milestone))
            .map(milestone -> milestone.title() + " — " + milestone.requirement())
            .toList();
    var memories =
        record.memories().stream()
            .map(memory ->
                new MemoryLine(
                    memory.kind().name().toLowerCase(Locale.ROOT),
                    memory.mapId(),
                    memory.describe(),
                    memory.recordedAt()))
            .toList();
    return new Detail(summary, bio, record.level().perkDescriptions(), missing, memories);
  }
}
