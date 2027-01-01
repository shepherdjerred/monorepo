package com.shepherdjerred.thestorm.advancements.adapter.paper;

import com.shepherdjerred.thestorm.advancements.adapter.db.JourneyStore;
import com.shepherdjerred.thestorm.advancements.domain.BreadthMilestones;
import com.shepherdjerred.thestorm.advancements.domain.Catalog;
import com.shepherdjerred.thestorm.advancements.domain.Grants;
import com.shepherdjerred.thestorm.advancements.domain.QuestMilestones;
import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.quests.app.QuestAchievements;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.snd.app.SndCareers;
import com.shepherdjerred.thestorm.snd.app.store.MatchStats;
import com.shepherdjerred.thestorm.snd.app.store.StatsStore;
import com.shepherdjerred.thestorm.spells.app.FocusReceipts;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.util.List;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/**
 * Listens to the other modules and awards the milestones they already saved. Reads that finish off
 * the main thread are completed back on it. Catch-up on join fills in what the player already
 * reached without a chat or Discord announcement. Locks, spells, and arena clears have no stored
 * history, so they are awarded only as they happen.
 */
public final class AdvancementFeeds implements Listener {

  private final Plugin plugin;
  private final Server server;
  private final Executor main;
  private final ComponentLogger logger;
  private final AdvancementAwarder awarder;
  private final QuestCompletions quests;
  private final QuestAchievements questAchievements;
  private final FocusReceipts focusReceipts;
  private final CreativeStatsRead creativeStats;
  private final StargateStatsRead gateStats;
  private final JourneyStore journeys;
  private final TownRead towns;
  private final StormShards shards;
  private final TrackLevels trackLevels;
  private final SkillLevels skillLevels;
  private final ArenaRecords arenaRecords;
  private final ArenaCatalog arenas;
  private final StatsStore stats;
  private final HomeStore homes;
  private final com.shepherdjerred.thestorm.shops.app.ShopStatsRead shops;

  public AdvancementFeeds(Plugin plugin, Server server, Executor main, FeedSources sources) {
    this.plugin = plugin;
    this.server = server;
    this.main = main;
    this.logger = sources.logger();
    this.awarder = sources.awarder();
    this.quests = sources.quests();
    this.questAchievements = sources.questAchievements();
    this.focusReceipts = sources.focusReceipts();
    this.creativeStats = sources.creativeStats();
    this.gateStats = sources.gateStats();
    this.journeys = sources.journeys();
    this.towns = sources.towns();
    this.shards = sources.shards();
    this.trackLevels = sources.trackLevels();
    this.skillLevels = sources.skillLevels();
    this.arenaRecords = sources.arenaRecords();
    this.arenas = sources.arenas();
    this.stats = sources.stats();
    this.homes = sources.homes();
    this.shops = sources.shops();
    subscribe(sources);
  }

  private void subscribe(FeedSources sources) {
    subscribeActivities(sources);
    sources.townMilestones().subscribe(this::town);
    sources
        .shardUpgrades()
        .subscribe(upgrade -> award(upgrade.player(), Grants.shard(upgrade.tier())));
    sources.shardUpgrades().subscribeAttempts(this::shardAttempt);
    sources
        .trackSignals()
        .subscribePurchases(
            grant -> award(grant.player(), Grants.track(grant.track().id(), grant.level())));
    sources.trackSignals().subscribeLoaded(this::tracksLoaded);
    sources.skillSignals().subscribe(this::skill);
    sources.arenaEvents().subscribe(this::arena);
    sources
        .spells()
        .subscribe(cast -> {
          award(cast.player(), Grants.firstSpell());
          award(cast.player(), Grants.spell(cast.spell()));
          var player = server.getPlayer(cast.player());
          if (player != null && Humans.isHuman(player)) spellVariety(player, false);
        });
    sources.careers().subscribe(this::career);
    sources.homeSignals().subscribe(player -> award(player, Grants.home()));
    sources.locks().subscribe(player -> award(player, Grants.lock()));
  }

  private void subscribeActivities(FeedSources sources) {
    sources
        .shopSignals()
        .subscribe(id ->
            main.execute(() -> {
              var player = server.getPlayer(id);
              if (player != null && Humans.isHuman(player)) {
                readShops(player, false);
              }
            }));
    sources
        .mechanicActions()
        .subscribe(action -> {
          var player = server.getPlayer(action.player());
          if (player == null || !Humans.isHuman(player)) {
            return;
          }
          recordFact(player, "mechanic:" + action.kind());
        });
    sources
        .qolActions()
        .subscribe(action -> {
          var player = server.getPlayer(action.player());
          if (player != null && Humans.isHuman(player)) {
            recordFact(player, "mechanic:" + action.kind());
          }
        });
    subscribeProgress(sources);
  }

  private void subscribeProgress(FeedSources sources) {
    sources.quests().subscribe(this::quests);
    sources
        .questAchievements()
        .subscribeAchievements(progress -> {
          var paths = QuestMilestones.earned(progress.completions(), progress.discoveries());
          if (progress.loaded()) recall(progress.player(), paths);
          else award(progress.player(), paths);
        });
    sources
        .spells()
        .subscribeFocus(id -> {
          var player = server.getPlayer(id);
          if (player != null && Humans.isHuman(player)) readFoci(player, false);
        });
    sources.creativeClaims().subscribe(id -> award(id, List.of("a_survival/creative_plot")));
    subscribeGates(sources);
  }

  private void subscribeGates(FeedSources sources) {
    sources
        .gateMilestones()
        .onCreated(id -> {
          var player = server.getPlayer(id);
          if (player != null && Humans.isHuman(player)) readGates(player, false);
        });
    sources
        .gateMilestones()
        .onTravelled(id -> {
          var player = server.getPlayer(id);
          if (player != null && Humans.isHuman(player)) {
            var _ =
                journeys
                    .increment(id)
                    .whenCompleteAsync(
                        (count, failure) -> {
                          if (failure != null)
                            logger.error("Could not save Stargate journey for {}", id, failure);
                          else if (player.isOnline()) awarder.grant(player, gateTrips(count));
                        },
                        main);
          }
        });
  }

  public void start() {
    server.getPluginManager().registerEvents(this, plugin);
    for (var player : server.getOnlinePlayers()) {
      if (Humans.isHuman(player)) {
        backfill(player);
      }
    }
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (Humans.isHuman(event.getPlayer())) {
      backfill(event.getPlayer());
      visitWorld(event.getPlayer());
    }
  }

  @EventHandler
  void onWorldChange(PlayerChangedWorldEvent event) {
    if (Humans.isHuman(event.getPlayer())) visitWorld(event.getPlayer());
  }

  private void visitWorld(Player player) {
    var here = player.getWorld().getName();
    if (Catalog.WORLDS.contains(here)) awarder.grant(player, List.of("a_survival/worlds/" + here));
    for (var name : Catalog.OPEN_WORLDS) {
      var advancement =
          server.getAdvancement(new NamespacedKey("thestorm", "a_survival/worlds/" + name));
      if (advancement == null) throw new IllegalStateException("missing world milestone " + name);
      if (!player.getAdvancementProgress(advancement).isDone()) return;
    }
    awarder.grant(player, List.of("a_survival/worlds/all"));
  }

  private void backfill(Player player) {
    questAchievements
        .achievementProgress(player.getUniqueId())
        .ifPresent(progress ->
            awarder.catchUp(
                player, QuestMilestones.earned(progress.completions(), progress.discoveries())));
    quests
        .counted(player.getUniqueId())
        .ifPresent(count -> awarder.catchUp(player, Grants.quests(count)));
    var claims = towns.claims(player.getUniqueId());
    if (claims.isPresent()) {
      awarder.catchUp(player, Grants.town(true, claims.getAsInt()));
    }
    var tier = carriedTier(player);
    if (tier > 0) {
      awarder.catchUp(player, Grants.shard(tier));
    }
    if (trackLevels.isLoaded(player.getUniqueId())) {
      grantTracks(player);
    }
    readSkills(player);
    spellVariety(player, true);
    readFoci(player, true);
    shardCombined(player, true);
    readGates(player, true);
    var _ =
        creativeStats
            .hasPlayerClaim(player.getUniqueId())
            .whenCompleteAsync(
                (claimed, failure) -> {
                  if (failure != null)
                    logger.error(
                        "Could not read creative plots for {}", player.getUniqueId(), failure);
                  else if (player.isOnline() && claimed)
                    awarder.catchUp(player, List.of("a_survival/creative_plot"));
                },
                main);
    var _ =
        journeys
            .count(player.getUniqueId())
            .whenCompleteAsync(
                (count, failure) -> {
                  if (failure != null)
                    logger.error(
                        "Could not read Stargate journeys for {}", player.getUniqueId(), failure);
                  else if (player.isOnline()) awarder.catchUp(player, gateTrips(count));
                },
                main);
    readWaves(player);
    readCareer(player);
    readObjectives(player, true);
    var _ =
        journeys
            .facts(player.getUniqueId())
            .whenCompleteAsync(
                (facts, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Could not read achievement facts for {}", player.getUniqueId(), failure);
                  } else if (player.isOnline()) {
                    grantFacts(player, facts, true);
                  }
                },
                main);
    readHomes(player);
    readShops(player, true);
  }

  private void recordFact(Player player, String fact) {
    recordFact(player.getUniqueId(), fact);
  }

  private void recordFact(UUID playerId, String fact) {
    var _ =
        journeys
            .recordFact(playerId, fact)
            .whenCompleteAsync(
                (facts, failure) -> {
                  if (failure != null) {
                    logger.error("Could not save achievement fact for {}", playerId, failure);
                  } else {
                    var player = server.getPlayer(playerId);
                    if (player != null && Humans.isHuman(player)) {
                      grantFacts(player, facts, false);
                    }
                  }
                },
                main);
  }

  private void grantFacts(Player player, java.util.Set<String> facts, boolean catchUp) {
    var actions =
        facts.stream()
            .filter(f -> f.startsWith("mechanic:"))
            .map(f -> f.substring("mechanic:".length()))
            .collect(java.util.stream.Collectors.toUnmodifiableSet());
    var paths = new java.util.ArrayList<>(Grants.mechanics(actions));
    if (facts.stream().filter(f -> f.startsWith("class:")).count() >= 3) {
      paths.add("e_arena/classes");
    }
    if (facts.contains("community:steward")) {
      paths.add("a_survival/community/steward");
    }
    if (catchUp) {
      awarder.catchUp(player, paths);
    } else {
      awarder.grant(player, paths);
    }
  }

  private void readShops(Player player, boolean catchUp) {
    var _ =
        shops
            .progress(player.getUniqueId())
            .thenCombine(
                shops.ownerShopCount(player.getUniqueId()),
                (progress, count) -> new ShopStanding(progress, count))
            .whenCompleteAsync(
                (standing, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Could not read shop progress for {}", player.getUniqueId(), failure);
                    return;
                  }
                  if (!player.isOnline()) {
                    return;
                  }
                  var p = standing.progress();
                  var paths =
                      Grants.shops(
                          new Grants.ShopCounts(
                              standing.shops(),
                              p.customerTrades(),
                              p.merchantTrades(),
                              p.bought(),
                              p.sold(),
                              p.partners(),
                              p.materials(),
                              p.merchants()));
                  if (catchUp) {
                    awarder.catchUp(player, paths);
                  } else {
                    awarder.grant(player, paths);
                  }
                },
                main);
  }

  private record ShopStanding(
      com.shepherdjerred.thestorm.shops.app.ShopStatsRead.Progress progress, int shops) {}

  private void readSkills(Player player) {
    var _ =
        skillLevels
            .progress(player.getUniqueId())
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null) {
                    logger.error("Could not read skills for {}", player.getUniqueId(), failure);
                    return;
                  }
                  if (!player.isOnline()) {
                    return;
                  }
                  for (var skill : progress.levels().entrySet()) {
                    awarder.catchUp(player, Grants.skill(skill.getKey(), skill.getValue()));
                  }
                  awarder.catchUp(player, BreadthMilestones.skills(progress.levels()));
                },
                main);
  }

  private void readWaves(Player player) {
    var _ =
        bestWave(player.getUniqueId())
            .whenCompleteAsync(
                (wave, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Could not read arena waves for {}", player.getUniqueId(), failure);
                    return;
                  }
                  if (player.isOnline()) {
                    // The stored record is the wave reached; the prior wave is known cleared.
                    awarder.catchUp(player, Grants.waves(Math.max(0, wave - 1)));
                  }
                },
                main);
  }

  private void readCareer(Player player) {
    var _ =
        stats
            .totals(player.getUniqueId())
            .whenCompleteAsync(
                (totals, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Could not read Search and Destroy stats for {}",
                        player.getUniqueId(),
                        failure);
                    return;
                  }
                  if (totals.isEmpty() || !player.isOnline()) {
                    return;
                  }
                  var row = totals.get();
                  awarder.catchUp(player, Grants.search(searchTotals(row, row.wins())));
                },
                main);
  }

  private void readHomes(Player player) {
    var _ =
        homes
            .homes(player.getUniqueId())
            .whenCompleteAsync(
                (saved, failure) -> {
                  if (failure != null) {
                    logger.error("Could not read homes for {}", player.getUniqueId(), failure);
                    return;
                  }
                  if (!saved.isEmpty() && player.isOnline()) {
                    awarder.catchUp(player, Grants.home());
                  }
                },
                main);
  }

  private void town(TownMilestones.Milestone milestone) {
    switch (milestone) {
      case TownMilestones.Milestone.CampFounded(var founder) ->
          award(founder, List.of("a_survival/community/camp"));
      case TownMilestones.Milestone.Chartered(var founder) ->
          award(founder, List.of("a_survival/community/charter"));
      case TownMilestones.Milestone.InvitationAccepted(var inviter) ->
          recordFact(inviter, "community:steward");
      case TownMilestones.Milestone.Founded(var ignored, var founder) ->
          award(founder, Grants.town(true, claimsOf(founder)));
      case TownMilestones.Milestone.Joined(var ignored, var player) ->
          award(player, Grants.town(true, claimsOf(player)));
      case TownMilestones.Milestone.Invited ignored -> {}
      case TownMilestones.Milestone.Grew(var townId, var ignored, var claims) -> {
        for (var member : towns.members(townId)) {
          award(member, Grants.town(true, claims));
        }
      }
    }
  }

  private int claimsOf(UUID player) {
    var claims = towns.claims(player);
    if (claims.isEmpty()) {
      throw new IllegalStateException(player + " has no town after joining one");
    }
    return claims.getAsInt();
  }

  private void tracksLoaded(UUID player) {
    var online = server.getPlayer(player);
    if (online != null && Humans.isHuman(online)) {
      grantTracks(online);
    }
  }

  private void grantTracks(Player player) {
    for (var track : Track.values()) {
      var level = trackLevels.level(player, track);
      if (level > 0) {
        awarder.catchUp(player, Grants.track(track.id(), level));
      }
    }
  }

  private void skill(SkillLevelUp levelUp) {
    award(levelUp.player(), Grants.skillCrossed(levelUp.skillId(), levelUp.from(), levelUp.to()));
    var player = server.getPlayer(levelUp.player());
    if (player != null && Humans.isHuman(player)) {
      var _ =
          skillLevels
              .progress(levelUp.player())
              .whenCompleteAsync(
                  (progress, failure) -> {
                    if (failure != null) {
                      logger.error("Could not read skills for {}", levelUp.player(), failure);
                    } else if (player.isOnline()) {
                      awarder.grant(player, BreadthMilestones.skills(progress.levels()));
                    }
                  },
                  main);
    }
  }

  private void spellVariety(Player player, boolean catchUp) {
    var count = 0;
    for (var spell : SpellCasts.spellIds()) {
      var key = NamespacedKey.fromString("thestorm:d_spells/" + spell);
      var advancement = key == null ? null : server.getAdvancement(key);
      if (advancement == null)
        throw new IllegalStateException("missing spell advancement " + spell);
      if (player.getAdvancementProgress(advancement).isDone()) count++;
    }
    if (catchUp) awarder.catchUp(player, BreadthMilestones.spells(count));
    else awarder.grant(player, BreadthMilestones.spells(count));
  }

  private void shardAttempt(ShardUpgrades.Attempt attempt) {
    if (attempt.outcome() != ShardUpgrades.Outcome.UPGRADED) return;
    var player = server.getPlayer(attempt.player());
    if (player == null || !Humans.isHuman(player)) return;
    var material = attempt.itemMaterial();
    if (material.endsWith("_SWORD")
        || material.endsWith("_AXE")
        || material.equals("BOW")
        || material.equals("CROSSBOW")
        || material.equals("TRIDENT")
        || material.equals("MACE")) {
      awarder.grant(player, List.of("a_survival/shard_weapon"));
    } else if (material.endsWith("_HELMET")
        || material.endsWith("_CHESTPLATE")
        || material.endsWith("_LEGGINGS")
        || material.endsWith("_BOOTS")) {
      awarder.grant(player, List.of("a_survival/shard_armor"));
    }
    shardCombined(player, false);
  }

  private void shardCombined(Player player, boolean catchUp) {
    var weapon = server.getAdvancement(new NamespacedKey("thestorm", "a_survival/shard_weapon"));
    var armor = server.getAdvancement(new NamespacedKey("thestorm", "a_survival/shard_armor"));
    if (weapon == null || armor == null)
      throw new IllegalStateException("missing shard achievements");
    if (player.getAdvancementProgress(weapon).isDone()
        && player.getAdvancementProgress(armor).isDone()) {
      if (catchUp) awarder.catchUp(player, List.of("a_survival/stormforged"));
      else awarder.grant(player, List.of("a_survival/stormforged"));
    }
  }

  private void readFoci(Player player, boolean catchUp) {
    var _ =
        focusReceipts
            .count(player.getUniqueId())
            .whenCompleteAsync(
                (count, failure) -> {
                  if (failure != null)
                    logger.error(
                        "Could not read focus receipts for {}", player.getUniqueId(), failure);
                  else if (player.isOnline()) {
                    if (catchUp) awarder.catchUp(player, BreadthMilestones.foci(count));
                    else awarder.grant(player, BreadthMilestones.foci(count));
                  }
                },
                main);
  }

  private static List<String> gateTrips(int count) {
    var paths = new java.util.ArrayList<String>();
    for (var threshold : new int[] {1, 10, 50})
      if (count >= threshold) paths.add("a_survival/gate_trips/" + threshold);
    return List.copyOf(paths);
  }

  private void readGates(Player player, boolean catchUp) {
    var _ =
        gateStats
            .playerGateCount(player.getUniqueId())
            .whenCompleteAsync(
                (count, failure) -> {
                  if (failure != null)
                    logger.error("Could not read Stargates for {}", player.getUniqueId(), failure);
                  else if (player.isOnline()) {
                    var paths = new java.util.ArrayList<String>();
                    for (var threshold : new int[] {1, 3, 5})
                      if (count >= threshold) paths.add("a_survival/gates/" + threshold);
                    if (catchUp) awarder.catchUp(player, paths);
                    else awarder.grant(player, paths);
                  }
                },
                main);
  }

  private void arena(ArenaNotification note) {
    for (var milestone : note.milestones()) {
      var earned = Grants.arenaNotice(milestone.kind(), milestone.wave());
      for (var fighter : milestone.fighters()) {
        award(fighter, earned);
        note.boss(milestone)
            .ifPresent(boss -> award(fighter, Grants.colosseumBoss(note.arenaId(), boss)));
      }
    }
    if (note.milestones().stream()
        .anyMatch(m -> m.kind().equals("WAVE_CLEARED") && m.wave() == 30)) {
      for (var fighter : note.fighterClasses()) {
        var player = server.getPlayer(fighter.player());
        if (player == null || !Humans.isHuman(player)) {
          continue;
        }
        recordFact(player, "class:" + fighter.kit());
      }
    }
  }

  private void career(SndCareers.Settled settled) {
    for (var line : settled.players()) {
      var online = server.getPlayer(line.player());
      if (online == null || !Humans.isHuman(online)) {
        continue;
      }
      readObjectives(online, false);
      var won = line.result() == MatchStats.Result.WIN;
      var afk = line.afk();
      var _ =
          stats
              .totals(line.player())
              .whenCompleteAsync(
                  (totals, failure) -> {
                    if (failure != null) {
                      logger.error(
                          "Could not read Search and Destroy stats for {}", line.player(), failure);
                      return;
                    }
                    if (totals.isEmpty() || !online.isOnline()) {
                      return;
                    }
                    var row = totals.get();
                    awarder.grant(
                        online,
                        Grants.search(
                            searchTotals(row, Grants.winsCountingThisMatch(row.wins(), won, afk))));
                  },
                  main);
    }
  }

  private void readObjectives(Player player, boolean catchUp) {
    var _ =
        stats
            .objectives(player.getUniqueId())
            .whenCompleteAsync(
                (objectives, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Could not read Search and Destroy objectives for {}",
                        player.getUniqueId(),
                        failure);
                    return;
                  }
                  if (!player.isOnline()) {
                    return;
                  }
                  var paths =
                      Grants.objectives(
                          new Grants.ObjectiveCounts(
                              objectives.arms(),
                              objectives.defuses(),
                              objectives.explosions(),
                              objectives.maps(),
                              objectives.winningKits()));
                  if (catchUp) {
                    awarder.catchUp(player, paths);
                  } else {
                    awarder.grant(player, paths);
                  }
                },
                main);
  }

  private CompletableFuture<Integer> bestWave(UUID player) {
    CompletableFuture<Integer> best = CompletableFuture.completedFuture(0);
    for (var arena : arenas.ids()) {
      best = best.thenCombine(arenaRecords.bestWave(player, arena), AdvancementFeeds::further);
    }
    return best;
  }

  private static int further(int soFar, OptionalInt wave) {
    return wave.isPresent() ? Math.max(soFar, wave.getAsInt()) : soFar;
  }

  private int carriedTier(Player player) {
    var tier = 0;
    var inventory = player.getInventory();
    tier = maxTier(tier, inventory.getStorageContents());
    tier = maxTier(tier, inventory.getArmorContents());
    tier = maxTier(tier, new @Nullable ItemStack[] {inventory.getItemInOffHand()});
    return maxTier(tier, player.getEnderChest().getContents());
  }

  private int maxTier(int tier, @Nullable ItemStack @Nullable [] items) {
    if (items == null) return tier;
    for (var item : items) {
      if (item == null) continue;
      var found = shards.stormTier(item);
      if (found.isPresent()) tier = Math.max(tier, found.getAsInt());
    }
    return tier;
  }

  private static Grants.SearchTotals searchTotals(StatsStore.Totals row, int wins) {
    return new Grants.SearchTotals(
        row.matches(), wins, row.kills(), row.assists(), row.bestWinStreak(), row.bestStreak());
  }

  /** A quest count restored on join is filled in quietly. One just completed is announced. */
  private void quests(QuestCompletions.Standing standing) {
    var paths = Grants.quests(standing.counted());
    switch (standing.origin()) {
      case LOADED -> recall(standing.player(), paths);
      case EARNED -> award(standing.player(), paths);
    }
  }

  private void award(UUID player, List<String> paths) {
    if (paths.isEmpty()) {
      return;
    }
    var online = server.getPlayer(player);
    if (online != null) {
      awarder.grant(online, paths);
    }
  }

  private void recall(UUID player, List<String> paths) {
    if (paths.isEmpty()) {
      return;
    }
    var online = server.getPlayer(player);
    if (online != null) {
      awarder.catchUp(online, paths);
    }
  }
}
