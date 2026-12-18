package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotBodies;
import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.app.BotDifficulty;
import com.shepherdjerred.thestorm.snd.app.BotDraftRequest;
import com.shepherdjerred.thestorm.snd.app.BotHandle;
import com.shepherdjerred.thestorm.snd.app.MatchView;
import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.app.Director;
import com.shepherdjerred.thestorm.sndbots.app.Governor;
import com.shepherdjerred.thestorm.sndbots.app.NavCatalog;
import com.shepherdjerred.thestorm.sndbots.app.StatsCache;
import com.shepherdjerred.thestorm.sndbots.domain.director.Draft;
import com.shepherdjerred.thestorm.sndbots.domain.director.Rating;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Quirk;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * The bots rwf asks for: {@code fill} runs the director against the personality catalog, the stored
 * ratings and the humans in the lobby, excluding any personality already reserved by a bot or whose
 * name an online human is using, and refuses outright when the chosen map has no current nav
 * artifact. Spawning and despawning go to the {@link Bodies}. The roster also owns each bot's
 * {@link BotBody} and the live {@link MatchSession}. Main thread only.
 */
public final class Roster implements BotBodies {

  private final Parts parts;
  private final Map<UUID, BotBody> bots = new LinkedHashMap<>();
  private @Nullable MatchSession session;
  private final com.shepherdjerred.thestorm.sndbots.app.CombatHarness harness =
      new com.shepherdjerred.thestorm.sndbots.app.CombatHarness();
  private Optional<BondRuntime> bonds = Optional.empty();
  private Optional<UUID> cheatsMatch = Optional.empty();
  private BotCheats cheats = BotCheats.NONE;

  public void bonding(BondRuntime runtime) {
    this.bonds = Optional.of(runtime);
  }

  public com.shepherdjerred.thestorm.sndbots.app.CombatHarness harness() {
    return harness;
  }

  /**
   * What the roster works from.
   *
   * @param server the server, for online human names
   * @param view rwf's read model
   * @param bodies the bodies
   * @param personalities the catalog
   * @param stats the cached records
   * @param nav the nav artifacts
   * @param governor whose level may shrink the draft
   * @param config the module settings
   * @param random the module's randomness
   * @param logger the module logger
   */
  public record Parts(
      Server server,
      MatchView view,
      Bodies bodies,
      PersonalityCatalog personalities,
      StatsCache stats,
      NavCatalog nav,
      Governor governor,
      SndBotsConfig config,
      RandomGenerator random,
      ComponentLogger logger) {}

  public Roster(Parts parts) {
    this.parts = parts;
  }

  public Bodies bodies() {
    return parts.bodies();
  }

  com.shepherdjerred.thestorm.snd.app.MatchExperiences.Frozen experience(UUID matchId) {
    return parts
        .view()
        .experience(matchId)
        .orElseThrow(() -> new IllegalStateException("match experience must freeze before draft"));
  }

  // ---- the rwf contract ------------------------------------------------------------------------

  @Override
  public List<BotHandle> fill(BotDraftRequest request) {
    if (!cheatsMatch.filter(request.matchId()::equals).isPresent() || request.cheats().any()) {
      cheatsMatch = Optional.of(request.matchId());
      cheats = request.cheats();
    }
    return fill(request.matchId(), request.slots(), request.difficulty());
  }

  /**
   * The cheats the host froze into {@code matchId}'s draft; none for any other match and for a
   * match the combat harness controls.
   */
  public BotCheats cheats(UUID matchId) {
    return cheatsMatch.filter(matchId::equals).isPresent() && !harness.controlled(matchId)
        ? cheats
        : BotCheats.NONE;
  }

  private List<BotHandle> fill(UUID matchId, int slots, Optional<BotDifficulty> difficulty) {
    var state = parts.view().current().map(MatchState::of);
    var mapId = state.flatMap(MatchState::mapId);
    if (mapId.isEmpty()) {
      parts.logger().error("sndbots: asked to fill match {} before a map was chosen", matchId);
      return List.of();
    }
    if (parts.nav().forMap(mapId.orElseThrow()).isEmpty()) {
      parts
          .logger()
          .error(
              "sndbots: map {} has no usable nav artifact ({}); the match runs humans-only",
              mapId.orElseThrow(),
              parts.nav().problems().getOrDefault(mapId.orElseThrow(), "not confirmed yet"));
      return List.of();
    }
    var wanted = Math.max(0, slots - parts.governor().draftReduction());
    var humanUuids =
        state.orElseThrow().combatants().stream()
            .filter(f -> !f.bot())
            .map(MatchState.Fighter::uuid)
            .toList();
    var returning =
        harness.controlled(matchId)
            ? Draft.Returning.NONE
            : new Draft.Returning(
                bonds.map(b -> b.returningWeights(humanUuids)).orElseGet(Map::of),
                bonds.map(BondRuntime::maxReturningSlots).orElse(0));
    var request =
        new Director.Request(
            parts.personalities(),
            parts.stats().ratings(),
            Collections.nCopies(humanUuids.size(), Rating.DEFAULT),
            wanted,
            reservedNames(),
            offered(parts.config().draft().availableKits()),
            Math.max(2, state.orElseThrow().teams().size()),
            parts.config().draft().rangedShare());
    var ordinary =
        harness
            .draft(matchId, slots, parts.personalities())
            .map(bots -> new Director.Pick(bots, 0))
            .orElseGet(() ->
                Director.pick(
                    request,
                    returning,
                    parts
                        .view()
                        .experience(matchId)
                        .orElseThrow(() ->
                            new IllegalStateException("match experience must freeze before draft")),
                    parts.random()));
    var pick =
        harness.controlled(matchId)
            ? ordinary
            : difficulty
                .map(level -> Director.inBand(ordinary, level, experience(matchId)))
                .orElse(ordinary);
    var handles = new ArrayList<BotHandle>();
    // rwf walks bots into the lobby in this order: the ones always late come last.
    var order =
        harness.controlled(matchId)
            ? pick.bots()
            : pick.bots().stream()
                .sorted(
                    Comparator.comparing((Director.Drafted drafted) ->
                        drafted.personality().quirks().contains(Quirk.LATE_TO_EVERYTHING)))
                .toList();
    for (var drafted : order) {
      var uuid = parts.bodies().create(drafted.personality());
      bots.put(uuid, new BotBody(uuid, drafted));
      handles.add(new BotHandle(drafted.personality().id(), uuid));
    }
    parts
        .logger()
        .info(
            "sndbots: drafted {} of {} bots for match {} (shift {})",
            handles.size(),
            slots,
            matchId,
            Math.round(pick.shift() * 100) / 100.0);
    return handles;
  }

  /**
   * The kit ids the match offers now, by rwf's rules: the ones anyone here may pick. A pick of any
   * other kit is refused as locked.
   */
  public Set<String> kitsOnOffer() {
    return parts.view().kitsOnOffer();
  }

  /**
   * The configured kits the match offers now: bots only play the kits the players here can, the
   * full list once it is on for anyone.
   */
  private Set<Kit> offered(Set<Kit> configured) {
    var onOffer = kitsOnOffer();
    var kits = EnumSet.noneOf(Kit.class);
    for (var kit : configured) {
      if (onOffer.contains(kit.name().toLowerCase(Locale.ROOT))) {
        kits.add(kit);
      }
    }
    return kits;
  }

  private Set<String> reservedNames() {
    var names = new HashSet<String>();
    for (var player : parts.server().getOnlinePlayers()) {
      if (!parts.bodies().isBot(player.getUniqueId())) {
        names.add(player.getName());
      }
    }
    for (var bot : bots.values()) {
      names.add(bot.drafted().personality().name());
    }
    return names;
  }

  @Override
  public void spawn(BotHandle bot, Location at) {
    if (!bots.containsKey(bot.uuid())) {
      throw new IllegalArgumentException("unknown bot " + bot);
    }
    parts.bodies().spawn(bot.uuid(), at);
  }

  @Override
  public Player move(BotHandle bot, Location to) {
    if (!bots.containsKey(bot.uuid())) {
      throw new IllegalArgumentException("unknown bot " + bot);
    }
    return parts.bodies().move(bot.uuid(), to);
  }

  @Override
  public void despawn(BotHandle bot) {
    var body = bots.remove(bot.uuid());
    if (body != null) {
      body.leaveMatch();
    }
    parts.bodies().despawn(bot.uuid());
  }

  @Override
  public Optional<Player> entity(BotHandle bot) {
    return parts.bodies().entity(bot.uuid());
  }

  @Override
  public boolean isBot(UUID entity) {
    return parts.bodies().isBot(entity);
  }

  // ---- the bots' side --------------------------------------------------------------------------

  public Optional<BotBody> bot(UUID uuid) {
    return Optional.ofNullable(bots.get(uuid));
  }

  /** Every bot drafted and not yet despawned, in draft order. */
  public List<BotBody> live() {
    return List.copyOf(bots.values());
  }

  public Optional<MatchSession> session() {
    return Optional.ofNullable(session);
  }

  void session(@Nullable MatchSession next) {
    session = next;
  }

  /** Whether {@code id} in the current session is a human. */
  public boolean isHuman(CombatantId id) {
    var current = session;
    if (current == null) {
      return false;
    }
    return current.ids().uuid(id).map(uuid -> !parts.bodies().isBot(uuid)).orElse(false);
  }

  /** The entity of any combatant: bots through their bodies, humans through the server. */
  public Optional<Player> anyEntity(UUID uuid) {
    if (parts.bodies().isBot(uuid)) {
      return parts.bodies().entity(uuid);
    }
    return Optional.ofNullable(parts.server().getPlayer(uuid));
  }

  /** Forgets every bot and despawns every body. */
  public void clear() {
    bots.clear();
    session = null;
    cheatsMatch = Optional.empty();
    cheats = BotCheats.NONE;
    parts.bodies().despawnAll();
  }
}
