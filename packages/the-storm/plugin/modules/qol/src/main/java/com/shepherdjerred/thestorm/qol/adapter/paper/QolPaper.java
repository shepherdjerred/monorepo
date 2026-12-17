package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.AfkStatus;
import com.shepherdjerred.thestorm.essentials.app.TeleportGuards;
import com.shepherdjerred.thestorm.qol.app.BankBook;
import com.shepherdjerred.thestorm.qol.app.CombatTracker;
import com.shepherdjerred.thestorm.qol.app.GraveLabelRollout;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.app.SortBook;
import com.shepherdjerred.thestorm.qol.app.store.BankStore;
import com.shepherdjerred.thestorm.qol.app.store.GraveStore;
import com.shepherdjerred.thestorm.qol.app.store.SortStore;
import com.shepherdjerred.thestorm.qol.domain.config.QolConfig;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePlacement;
import com.shepherdjerred.thestorm.qol.domain.sort.CategoryCatalog;
import com.shepherdjerred.thestorm.qol.domain.sort.SortSwitches;
import com.shepherdjerred.thestorm.qol.domain.text.DurationText;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;

/**
 * Wires qol into Paper: listeners, commands, permissions, periodic checks and the teleport guard.
 */
public final class QolPaper {

  private static final Duration EVERY_SECOND = Duration.ofSeconds(1);

  private final List<Listener> listeners = new ArrayList<>();
  private final List<Cancellable> tasks = new ArrayList<>();
  private final QolPermissions permissions;
  private final CombatTracker combat;
  private final SleepListener sleep;
  private final BankBook banks;
  private final SortBook sorts;
  private final GraveLabels labels;
  private final ComponentLogger logger;
  private boolean stopped;

  private QolPaper(
      QolPermissions permissions,
      CombatTracker combat,
      SleepListener sleep,
      BankBook banks,
      SortBook sorts,
      GraveLabels labels,
      ComponentLogger logger) {
    this.permissions = permissions;
    this.combat = combat;
    this.sleep = sleep;
    this.banks = banks;
    this.sorts = sorts;
    this.labels = labels;
    this.logger = logger;
  }

  /**
   * What qol works with.
   *
   * @param store grave storage
   * @param graves the graves in memory
   * @param combat combat tags
   * @param protection land protection, for grave spots and chest sorting
   * @param guards essentials' teleport guards, for the combat guard
   * @param afk essentials' away status, for the sleep vote
   * @param sealed worlds the graves stay out of
   * @param banks deposit bank storage
   * @param sorts per-player sort switches
   * @param labels whether graves show floating labels
   */
  public record App(
      GraveStore store,
      GraveRegistry graves,
      CombatTracker combat,
      Protection protection,
      TeleportGuards guards,
      AfkStatus afk,
      SealedWorlds sealed,
      BankStore banks,
      SortStore sorts,
      GraveLabelRollout labels) {}

  /** Categories plus the server calls used while the module is starting. */
  record Boot(CategoryCatalog categories, ServerHooks hooks) {}

  public static QolPaper start(
      ModuleContext context, QolConfig config, App app, CategoryCatalog categories) {
    return start(context, config, app, new Boot(categories, ServerHooks.PAPER));
  }

  /** {@link #start(ModuleContext, QolConfig, App, CategoryCatalog)} with the given server calls. */
  static QolPaper start(ModuleContext context, QolConfig config, App app, Boot boot) {
    var categories = boot.categories();
    var hooks = boot.hooks();
    InventorySorter.use(categories);
    var server = context.plugin().getServer();
    var runtime =
        new QolRuntime(
            server,
            context.scheduler(),
            context.time(),
            context.logger(),
            context.hud().actionBars());
    var permissions = new QolPermissions(server.getPluginManager());
    permissions.register(config.bank().groups().keySet());

    var policy = config.graves().policy();
    var labels = new GraveLabels(runtime, app.graves(), policy, app.labels());
    var parts =
        new GraveParts(
            app.store(),
            app.graves(),
            new GravePlacement(config.graves().searchRadius()),
            policy,
            app.protection(),
            hooks,
            app.sealed(),
            context.services().require(BlockChanges.class),
            labels);
    var safe = new LastSafeSpots();
    var upkeep = new GraveUpkeep(runtime, parts);
    var deaths = new GraveDeaths(runtime, parts, safe, context.random());
    var opening = new GraveOpening(runtime, parts, upkeep, context.random());
    var actions = new com.shepherdjerred.thestorm.qol.app.QolActions();
    context.services().provide(com.shepherdjerred.thestorm.qol.app.QolActions.class, actions);
    var sorting = new ContainerSorting(app.protection(), actions);
    var combat = new CombatListener(runtime, app.combat(), config.combat(), app.sealed());
    var sleep = new SleepListener(runtime, app.afk(), config.sleep().percent());
    var banks = new BankBook();
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class)
        .register(
            "banks",
            area -> {
              if (!banks.isLoaded()) throw new IllegalStateException("Banks are loading");
              return banks.all().stream()
                  .filter(bank ->
                      area.contains(
                              bank.sign().world(),
                              bank.sign().x(),
                              bank.sign().y(),
                              bank.sign().z())
                          || area.contains(
                              bank.container().world(),
                              bank.container().x(),
                              bank.container().y(),
                              bank.container().z())
                          || bank.shelves().stream()
                              .anyMatch(shelf ->
                                  area.contains(
                                          shelf.sign().world(),
                                          shelf.sign().x(),
                                          shelf.sign().y(),
                                          shelf.sign().z())
                                      || area.contains(
                                          shelf.container().world(),
                                          shelf.container().x(),
                                          shelf.container().y(),
                                          shelf.container().z())))
                  .map(Object::toString)
                  .sorted()
                  .collect(java.util.stream.Collectors.joining("\n"));
            });
    var bankListener =
        new Banks(
            new Banks.Gear(
                runtime, banks, app.banks(), config.bank(), app.protection(), context.services()));
    var sortDefaults = SortSwitches.defaults(config.sort().defaults());
    var sorts = new SortBook(sortDefaults);
    SortSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        sorts,
        app.sorts(),
        context.scheduler().mainThread());
    var sortBehavior =
        new SortBehavior(
            new SortBehavior.Wiring(runtime, sorts, app.sorts(), config.sort(), sorting));
    var paper =
        new QolPaper(permissions, app.combat(), sleep, banks, sorts, labels, context.logger());
    if (server.getPluginManager().getPlugin("BlueMap") != null) {
      paper.tasks.add(
          com.shepherdjerred.thestorm.qol.adapter.livemap.LiveMapGraves.start(
              context, app.graves(), policy));
    }

    app.guards()
        .add((mover, destination) ->
            app.combat()
                .remaining(mover)
                .map(remaining ->
                    HouseStyle.error(
                        Say.COMBAT,
                        Component.text(
                            "You cannot teleport while in combat ("
                                + DurationText.of(remaining)
                                + " left)."))));

    var commands = new QolCommands(runtime, app.graves(), policy);
    var bankCommands = new BankCommands(bankListener);
    var sortCommands = new SortCommands(sortBehavior);
    var liveMapCommands = new LiveMapCommands();
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              commands.register(context.commands(event.registrar()));
              bankCommands.register(context.commands(event.registrar()));
              sortCommands.register(context.commands(event.registrar()));
              liveMapCommands.register(context.commands(event.registrar()));
            });

    paper.listeners.add(new GraveListener(deaths, opening, upkeep, safe));
    paper.listeners.add(new GraveShield());
    paper.listeners.add(new BeaconRepair(runtime));
    paper.listeners.add(combat);
    paper.listeners.add(sleep);
    if (config.sort().sneakPunch()) {
      paper.listeners.add(new SortListener(sorting));
    }
    paper.listeners.add(bankListener);
    paper.listeners.add(sortBehavior);
    paper.listeners.forEach(
        listener -> server.getPluginManager().registerEvents(listener, context.plugin()));
    sleep.start();
    labels.start();

    var scheduler = context.scheduler();
    paper.tasks.addAll(
        List.of(
            scheduler.repeatOnMainThread(
                EVERY_SECOND, EVERY_SECOND, () -> server.getOnlinePlayers().forEach(safe::sample)),
            scheduler.repeatOnMainThread(EVERY_SECOND, EVERY_SECOND, combat::tick),
            scheduler.repeatOnMainThread(EVERY_SECOND, EVERY_SECOND, sleep::tick),
            scheduler.repeatOnMainThread(
                Duration.ofMinutes(1), Duration.ofMinutes(1), bankListener::sweep)));
    upkeep.load(
        paper::gravesUnreadable,
        () ->
            server
                .getOnlinePlayers()
                .forEach(player -> {
                  deaths.recover(player);
                  opening.recover(player);
                  upkeep.expireNear(player);
                  opening.nearby(player);
                }));
    runtime.onMain(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
            .epochs()
            .loaded()
            .thenCompose(ignored -> app.banks().loadAll()),
        "load banks",
        loaded -> {
          if (!paper.stopped) {
            banks.load(loaded);
            bankListener.discoverLoaded();
          }
        },
        failure -> {
          if (!paper.stopped) {
            paper.banksUnreadable();
          }
        });
    runtime.onMain(
        app.sorts().loadAll(),
        "load sort settings",
        loaded -> {
          if (!paper.stopped) {
            sorts.load(loaded);
          }
        },
        failure -> {
          if (!paper.stopped) {
            paper.sortsUnreadable();
          }
        });
    return paper;
  }

  BankBook banks() {
    return banks;
  }

  /** Removes the reset account's labels before its graves leave memory. */
  public void resetGraveLabels(java.util.UUID player) {
    labels.hideOwner(player);
  }

  /** Account epochs revoke unloaded definitions; remove their active cache entries as well. */
  public void resetBanks(java.util.UUID player) {
    for (var bank : java.util.List.copyOf(banks.all())) {
      if (bank.owner().equals(player)) banks.remove(bank.id());
      else banks.put(bank.withoutGrant(player));
    }
  }

  SortBook sorts() {
    return sorts;
  }

  /** Sort settings could not be read: qol stops rather than guess who wants automatic sorting. */
  private void sortsUnreadable() {
    logger.error(
        Component.text(
            "qol stopped: sort settings could not be loaded from storage. Sorting stays unused"
                + " until the server restarts with working storage."));
    stop();
  }

  /** Banks could not be read: qol stops rather than shelve from a partial picture. */
  private void banksUnreadable() {
    logger.error(
        Component.text(
            "qol stopped: banks could not be loaded from storage. Deposit banks stay unused until"
                + " the server restarts with working storage."));
    stop();
  }

  /** Graves could not be read: qol stops rather than run graves on a partial picture. */
  private void gravesUnreadable() {
    logger.error(
        Component.text(
            "qol stopped: graves could not be loaded from storage. Deaths drop items as vanilla"
                + " until the server restarts with working storage."));
    stop();
  }

  /**
   * Stops everything started here except commands, which Paper keeps until shutdown, and the
   * teleport guard, which cannot be removed and allows every teleport once the tags are cleared.
   */
  public void stop() {
    if (stopped) {
      return;
    }
    stopped = true;
    tasks.forEach(Cancellable::cancel);
    listeners.forEach(HandlerList::unregisterAll);
    permissions.unregister();
    combat.clearAll();
    sleep.stop();
    labels.stop();
  }
}
