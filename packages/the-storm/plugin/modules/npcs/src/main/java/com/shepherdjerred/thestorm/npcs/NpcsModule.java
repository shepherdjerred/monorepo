package com.shepherdjerred.thestorm.npcs;

import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.npcs.adapter.content.ContentLoader;
import com.shepherdjerred.thestorm.npcs.adapter.db.JooqNpcStateStore;
import com.shepherdjerred.thestorm.npcs.adapter.paper.NpcsPaper;
import com.shepherdjerred.thestorm.npcs.app.ActionRegistry;
import com.shepherdjerred.thestorm.npcs.app.ContentSource;
import com.shepherdjerred.thestorm.npcs.app.DialogueRegistry;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.app.NpcDialogs;
import com.shepherdjerred.thestorm.npcs.app.NpcDirectory;
import com.shepherdjerred.thestorm.npcs.app.NpcMarkers;
import com.shepherdjerred.thestorm.npcs.app.Trainer;
import com.shepherdjerred.thestorm.npcs.app.TrainerWording;
import com.shepherdjerred.thestorm.npcs.domain.NpcsCopy;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceCompiler;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentRules;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackPurchases;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Server;
import org.jspecify.annotations.Nullable;

/**
 * NPCs, replacing Citizens and Sentinel: Mannequins defined as content, reconciled with the world,
 * walked through daily schedules, talking through the Dialog API, training tracks, and carrying
 * per-player quest markers. Publishes {@link NpcDirectory}, {@link NpcDialogs}, {@link NpcActions}
 * and {@link NpcMarkers}.
 */
public final class NpcsModule implements StormModule {

  private @Nullable Cancellable running;

  @Override
  public String id() {
    return "npcs";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), NpcsModule.class.getClassLoader());
    var config = context.loadConfig("npcs.yml", NpcsConfig.class);
    var server = context.plugin().getServer();
    var dataDirectory = context.dataDirectory();
    var content = requireValid(ContentLoader.load(dataDirectory, rules(server)));
    var ambienceFile = context.loadConfig("npcs-ambience.yml", AmbienceFile.class);
    var ambience =
        requireValidAmbience(AmbienceCompiler.compile("npcs-ambience.yml", ambienceFile, content));
    var catalog = new NpcCatalog(content);
    var dialogues = new DialogueRegistry();
    var actions = new ActionRegistry();
    var formatter = context.services().require(MoneyFormatter.class);
    var trainer =
        new Trainer(
            context.services().require(TrackPurchases.class),
            context.services().require(TrackLevels.class),
            new TrainerWording(amount -> formatter.words(Money.crystals(amount)), context.time()),
            context.scheduler().mainThread());
    var installed =
        NpcsPaper.install(
            context,
            config,
            new NpcsPaper.Parts(
                catalog,
                dialogues,
                actions,
                trainer,
                () -> source(dataDirectory, rules(server)),
                context.compute().executor(),
                new JooqNpcStateStore(context.database()),
                ambience,
                Optional.of(context.loadConfig("npcs-professions.yml", ProfessionFile.class))),
            NpcsPaper.Hooks.paper(context, config));
    context
        .services()
        .find(ServerShops.class)
        .ifPresent(shops -> registerShopActions(shops, actions, installed.locations()));
    var residents =
        LiveMapPoints.start(
            context,
            "thestorm-npcs",
            NpcsCopy.mapResidentsLabel(),
            () ->
                catalog.content().sortedNpcs().stream()
                    .filter(npc -> !npc.roles().contains("quest-giver"))
                    .map(npc -> mapPoint(npc, npc.name()))
                    .toList());
    var questGivers =
        LiveMapPoints.start(
            context,
            "thestorm-quest-givers",
            NpcsCopy.mapQuestGiversLabel(),
            () ->
                catalog.content().sortedNpcs().stream()
                    .filter(npc -> npc.roles().contains("quest-giver"))
                    .map(npc -> mapPoint(npc, npc.name()))
                    .toList());
    var snd =
        LiveMapPoints.start(
            context,
            "thestorm-snd",
            NpcsCopy.mapSndLabel(),
            () ->
                catalog.content().npc("cassian").stream()
                    .map(npc -> mapPoint(npc, NpcsCopy.mapSndGuidePoint()))
                    .toList());
    running =
        () -> {
          residents.cancel();
          questGivers.cancel();
          snd.cancel();
          installed.shutdown().cancel();
        };
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), installed.reset());
    context.services().provide(NpcDirectory.class, catalog);
    context.services().provide(NpcDialogs.class, dialogues);
    context.services().provide(NpcActions.class, actions);
    context.services().provide(NpcMarkers.class, installed.markers());
    // Modules after this one register their actions during enable; check once they all have.
    context
        .scheduler()
        .runOnMainThread(() -> {
          var missing = actions.missing(catalog.content().dialogues().values());
          if (!missing.isEmpty()) {
            context.logger().error("NPC dialogues use actions no module registered: {}", missing);
          }
        });
  }

  @Override
  public void disable() {
    if (running != null) {
      running.cancel();
      running = null;
    }
  }

  /** What content must agree with: the loaded worlds and the tracks a trainer may teach. */
  private static LiveMapPoints.Point mapPoint(
      com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition npc, String label) {
    var home = npc.home();
    var pos = home.position();
    return new LiveMapPoints.Point(npc.id(), home.world(), pos.x(), pos.y(), pos.z(), label);
  }

  static ContentRules rules(Server server) {
    return new ContentRules(
        server.getWorlds().stream()
            .map(world -> world.getKey().asString())
            .collect(Collectors.toUnmodifiableSet()),
        Arrays.stream(Track.values()).map(Track::id).collect(Collectors.toUnmodifiableSet()));
  }

  private static ContentSource source(Path dataDirectory, ContentRules rules) {
    return () -> ContentLoader.load(dataDirectory, rules);
  }

  static void registerShopActions(
      ServerShops shops, ActionRegistry actions, Function<String, Optional<Location>> locations) {
    for (var catalogId : shops.catalogIds()) {
      var actionId = "shops." + catalogId.replace('-', '_');
      actions.register(
          actionId,
          (player, npc) ->
              locations
                  .apply(npc.id())
                  .ifPresentOrElse(
                      shopkeeper -> shops.open(player, catalogId, shopkeeper),
                      () ->
                          player.sendMessage(
                              HouseStyle.info(
                                  npc.name(), Component.text(NpcsCopy.talkAwayFromStall())))));
    }
  }

  private static Content requireValid(Result<Content, List<ContentProblem>> loaded) {
    return switch (loaded) {
      case Result.Ok<Content, List<ContentProblem>>(var content) -> content;
      case Result.Err<Content, List<ContentProblem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid NPC content:\n"
                  + String.join("\n", problems.stream().map(ContentProblem::toString).toList()));
    };
  }

  private static AmbienceConfig requireValidAmbience(
      Result<AmbienceConfig, List<ContentProblem>> compiled) {
    return switch (compiled) {
      case Result.Ok<AmbienceConfig, List<ContentProblem>>(var config) -> config;
      case Result.Err<AmbienceConfig, List<ContentProblem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid NPC ambience:\n"
                  + String.join("\n", problems.stream().map(ContentProblem::toString).toList()));
    };
  }
}
