package com.shepherdjerred.thestorm.quests;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.npcs.app.NpcDialogs;
import com.shepherdjerred.thestorm.npcs.app.NpcDirectory;
import com.shepherdjerred.thestorm.npcs.app.NpcMarkers;
import com.shepherdjerred.thestorm.npcs.app.NpcRef;
import com.shepherdjerred.thestorm.quests.adapter.content.CollectionsLoader;
import com.shepherdjerred.thestorm.quests.adapter.content.ContentLoader;
import com.shepherdjerred.thestorm.quests.adapter.content.InkDialogue;
import com.shepherdjerred.thestorm.quests.adapter.db.JooqPlacedBlocks;
import com.shepherdjerred.thestorm.quests.adapter.db.JooqQuestStatsRead;
import com.shepherdjerred.thestorm.quests.adapter.db.JooqQuestStore;
import com.shepherdjerred.thestorm.quests.adapter.discord.QuestDiscordPosts;
import com.shepherdjerred.thestorm.quests.adapter.luckperms.LuckPermsGrants;
import com.shepherdjerred.thestorm.quests.adapter.paper.QuestCompletionTitles;
import com.shepherdjerred.thestorm.quests.adapter.paper.QuestsPaper;
import com.shepherdjerred.thestorm.quests.adapter.paper.Registries;
import com.shepherdjerred.thestorm.quests.app.QuestAchievements;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.quests.app.QuestProgress;
import com.shepherdjerred.thestorm.quests.app.QuestService;
import com.shepherdjerred.thestorm.quests.app.QuestStatsRead;
import com.shepherdjerred.thestorm.quests.app.WalletRewards;
import com.shepherdjerred.thestorm.quests.domain.board.BoardQuests;
import com.shepherdjerred.thestorm.quests.domain.config.QuestsConfig;
import com.shepherdjerred.thestorm.quests.domain.content.Collections;
import com.shepherdjerred.thestorm.quests.domain.content.ContentCheck;
import com.shepherdjerred.thestorm.quests.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.model.Action;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.util.List;
import net.luckperms.api.LuckPermsProvider;
import org.jspecify.annotations.Nullable;

/**
 * Quests, replacing BetonQuest and Quests: content-defined statecharts offered and handed in at
 * NPCs, with reputation, quest points, a radiant daily and weekly board, party credit, a tracking
 * sidebar and a journal. Content is linted at enable and refuses to load if anything is wrong.
 * Publishes {@link QuestHooks} (custom objectives and actions) and {@link QuestProgress}.
 */
public final class QuestsModule implements StormModule {

  private @Nullable Cancellable tick;

  @Override
  public String id() {
    return "quests";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("quests.yml", QuestsConfig.class);
    context.database().migrate(id(), QuestsModule.class.getClassLoader());
    var services = context.services();
    var npcs = services.require(NpcDirectory.class);
    var mainWorld = context.plugin().getServer().getWorld(config.mainWorld());
    if (mainWorld == null) {
      throw new IllegalStateException("Quest main world is not loaded: " + config.mainWorld());
    }
    var rules =
        new ContentCheck.Rules(
            Registries.of(context.plugin().getServer(), npcs),
            config.budget(),
            config.board().npc(),
            mainWorld.getKey().asString());
    var content = requireValid(ContentLoader.load(context.dataDirectory(), rules));
    var spells = services.find(SpellScrolls.class);
    for (var quest : content.quests().values()) {
      var actions = new java.util.ArrayList<Action>();
      actions.addAll(quest.onAccept());
      actions.addAll(quest.rewards());
      quest.stages().values().forEach(stage -> actions.addAll(stage.onComplete()));
      for (var action : actions) {
        if (action instanceof Action.Custom(var hook, var argument)
            && hook.equals("spellbook")
            && !spells
                .orElseThrow(() -> new IllegalStateException("Quest spellbooks require spells"))
                .discoverableSpellIds()
                .contains(argument)) {
          throw new IllegalStateException(
              "Quest " + quest.id() + " names a non-discoverable spell: " + argument);
        }
      }
    }
    // Fail module enable before players join if an enabled board period has no templates.
    var _ =
        new BoardQuests.Pool(
            config.calendar(),
            content.templates(),
            config.board().dailies(),
            config.board().weeklies());
    var collections =
        requireCollections(
            CollectionsLoader.load(context.dataDirectory(), rules.registry().items()));
    var ink = InkDialogue.load(context.dataDirectory(), content);
    // The seasonal calendar registers later and checks these events exist.
    var seasons = services.require(ActiveSeasons.class);
    seasons.reference(id(), content.seasons());
    var paper =
        new QuestsPaper(
            context,
            config,
            new QuestsPaper.Ports(
                services.require(TrackLevels.class),
                services.require(Protection.class),
                npcs,
                services.require(NpcDialogs.class),
                services.require(NpcActions.class),
                services.require(NpcMarkers.class),
                services.require(PlayerDirectory.class)));
    var rewards =
        new WalletRewards(
            services.require(Wallets.class),
            services.require(MoneyFormatter.class),
            new LuckPermsGrants(LuckPermsProvider.get()));
    var store = new JooqQuestStore(context.database());
    var service =
        new QuestService(
            new QuestService.Wiring(
                content,
                collections,
                config,
                store,
                paper.world(content),
                rewards,
                npc -> npcs.find(npc).map(QuestsModule::shortName).orElse(npc),
                context.scheduler().mainThread(),
                context.time(),
                context.random(),
                context.logger(),
                context.analytics()),
            ink);
    service.onAction(
        "spellbook",
        (player, id) -> {
          var book = spells.orElseThrow().book(id, 1).orElseThrow();
          for (var overflow : player.getInventory().addItem(book).values()) {
            player
                .getWorld()
                .dropItemNaturally(
                    java.util.Objects.requireNonNull(player.getLocation()), overflow);
          }
        });
    QuestCompletionTitles.install(context, service);
    services
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), player -> store.reset(player).thenRun(() -> service.forget(player)));
    services
        .find(DiscordRelay.class)
        .map(relay -> new QuestDiscordPosts(relay, context.plugin().getServer(), context.logger()))
        .ifPresent(posts -> service.onMilestone(posts::accept));
    services.provide(QuestHooks.class, service);
    services.provide(QuestProgress.class, service);
    services.provide(QuestCompletions.class, service);
    services.provide(QuestAchievements.class, service);
    services.provide(QuestStatsRead.class, new JooqQuestStatsRead(context.database()));
    var placed =
        new JooqPlacedBlocks(
            context.database(),
            config.placedBlocks().capacity(),
            context.time().millis(),
            context.logger());
    tick = paper.install(service, paper.dialogJournal(service), placed);
    context
        .logger()
        .info(
            "Loaded {} quests, {} board templates and {} collections",
            content.quests().size(),
            content.templates().size(),
            collections.entries().size());
  }

  @Override
  public void disable() {
    if (tick != null) {
      tick.cancel();
      tick = null;
    }
  }

  /** "Thomas" from "Thomas · Blacksmith": NPC names carry their role after a middle dot. */
  static String shortName(NpcRef npc) {
    var dot = npc.name().indexOf(" · ");
    return dot < 0 ? npc.name() : npc.name().substring(0, dot);
  }

  private static QuestContent requireValid(Result<QuestContent, List<ContentProblem>> loaded) {
    return switch (loaded) {
      case Result.Ok<QuestContent, List<ContentProblem>>(var content) -> content;
      case Result.Err<QuestContent, List<ContentProblem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid quest content:\n"
                  + String.join("\n", problems.stream().map(ContentProblem::toString).toList()));
    };
  }

  private static Collections requireCollections(Result<Collections, List<ContentProblem>> loaded) {
    return switch (loaded) {
      case Result.Ok<Collections, List<ContentProblem>>(var content) -> content;
      case Result.Err<Collections, List<ContentProblem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid collection content:\n"
                  + String.join("\n", problems.stream().map(ContentProblem::toString).toList()));
    };
  }
}
