package com.shepherdjerred.thestorm.friends;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.FriendAccess;
import com.shepherdjerred.thestorm.core.players.FriendDiscovery;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.friends.adapter.db.JooqFriendsStore;
import com.shepherdjerred.thestorm.friends.adapter.db.JooqPlayerReset;
import com.shepherdjerred.thestorm.friends.adapter.paper.FriendCommands;
import com.shepherdjerred.thestorm.friends.adapter.paper.FriendNotices;
import com.shepherdjerred.thestorm.friends.adapter.paper.FriendReviews;
import com.shepherdjerred.thestorm.friends.adapter.paper.FriendTips;
import com.shepherdjerred.thestorm.friends.app.FriendBook;
import com.shepherdjerred.thestorm.friends.app.FriendService;
import com.shepherdjerred.thestorm.friends.domain.FriendsConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Mutual friendships. Publishes core's {@link Friends} port, served from memory, which other
 * modules find when this module is on; it needs only the core player directory, so it enables
 * early.
 */
public final class FriendsModule implements StormModule {

  private static final long LOAD_TIMEOUT_SECONDS = 30;

  @Override
  public String id() {
    return "friends";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("friends.yml", FriendsConfig.class);
    context.database().migrate(id(), FriendsModule.class.getClassLoader());
    var store = new JooqFriendsStore(context.database());
    var book = new FriendBook();
    book.reload(await(store.loadAll()));
    var mainThread = context.scheduler().mainThread();
    var service =
        new FriendService(
            book,
            store,
            new FriendService.Dependencies(
                config,
                new FriendService.Execution(
                    context.time(),
                    mainThread,
                    failure ->
                        context
                            .logger()
                            .error(
                                "Friends could not be reloaded after a failed save; friend changes"
                                    + " stay refused until the server restarts",
                                failure),
                    context.random()),
                (owner, other) ->
                    context
                        .services()
                        .find(FriendAccess.class)
                        .flatMap(access -> access.project(owner, other)),
                IgnoreLookup.from(context.services())));
    context.services().provide(Friends.class, book);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.players.AccessSupport.Friend.class, service::support);

    var reset = new JooqPlayerReset(context.database());
    context
        .services()
        .require(PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                reset
                    .reset(player)
                    .thenCompose(ignored -> store.loadAll())
                    .thenAcceptAsync(
                        snapshot -> {
                          book.reload(snapshot);
                          book.forgetName(player);
                        },
                        mainThread));

    var directory = context.services().require(PlayerDirectory.class);
    for (var player : book.players()) {
      var _ =
          directory
              .byId(player)
              .thenAcceptAsync(
                  found ->
                      found
                          .filter(known -> book.knownName(known.uuid()).isEmpty())
                          .ifPresent(known -> book.rememberName(known.uuid(), known.lastName())),
                  mainThread);
    }

    var server = context.plugin().getServer();
    var tips = new FriendTips(service, context);
    context.services().provide(FriendDiscovery.class, tips);
    server.getPluginManager().registerEvents(tips, context.plugin());
    context
        .services()
        .provide(com.shepherdjerred.thestorm.core.players.Recap.Pending.class, book::requested);
    server
        .getPluginManager()
        .registerEvents(new FriendNotices(book, server, context.services()), context.plugin());
    var reviews = new FriendReviews(service, context.services(), mainThread);
    server.getPluginManager().registerEvents(reviews, context.plugin());
    var commands = new FriendCommands(service, context, reviews);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
  }

  private static <T> T await(CompletableFuture<T> load) {
    try {
      return load.get(LOAD_TIMEOUT_SECONDS, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("interrupted while loading friends", e);
    } catch (ExecutionException | TimeoutException e) {
      throw new IllegalStateException("could not load friends", e);
    }
  }
}
