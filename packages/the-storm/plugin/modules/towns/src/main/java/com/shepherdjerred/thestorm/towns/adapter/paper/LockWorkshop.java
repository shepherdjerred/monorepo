package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.button;
import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.error;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.FluidCollisionMode;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;

final class LockWorkshop implements Listener {
  private static final String NAME = "player";
  private static final String OPTIONS = "options";
  private static final String TOKEN = "review";
  private final LockPanels panels;
  private final LockEdits edits;
  private final LockService service;
  private final LookedAtLock lookedAt;
  private final Names names;
  private final Map<UUID, Hand> sessions = new HashMap<>();

  private record Hand(
      LockInvitation invite, UUID world, Instant until, Map<UUID, Lock> selection) {}

  record Parts(LockService service, LockGuard guard, TownsState state, Names names) {}

  LockWorkshop(LockEdits edits, Parts parts) {
    this.edits = edits;
    service = parts.service();
    lookedAt = new LookedAtLock(parts.guard());
    names = parts.names();
    panels = new LockPanels(edits, parts.state(), service, names);
  }

  private Optional<Lock> target(Player player) {
    return lookedAt.of(player).flatMap(service.book()::byId);
  }

  private void targeted(Player player, Consumer<Lock> action) {
    target(player).ifPresentOrElse(action, () -> error(player, TownsCopy.workshopLook()));
  }

  void persist(Player player) {
    edits.persist(player, target(player));
  }

  LiteralArgumentBuilder<CommandSourceStack> root() {
    var root = Commands.literal("lock");
    root.then(
        Commands.literal("menu")
            .executes(context ->
                TownCommands.asPlayer(
                    context, player -> targeted(player, lock -> panels.home(player, lock)))));
    for (var level : List.of("onlyme", "shared", "everyone")) {
      root.then(
          Commands.literal(level)
              .executes(context ->
                  TownCommands.asPlayer(
                      context,
                      player -> targeted(player, lock -> panels.level(player, lock, level)))));
    }
    for (var group : List.of("nation", "townmove", "town")) {
      var branch = Commands.literal(group);
      for (var state : List.of("on", "off")) {
        branch.then(
            Commands.literal(state)
                .executes(context ->
                    TownCommands.asPlayer(
                        context,
                        player ->
                            targeted(
                                player,
                                lock -> panels.group(player, lock, group, state.equals("on"))))));
      }
      root.then(branch);
    }
    var all =
        Commands.literal("all")
            .then(area("trust", false))
            .then(area("untrust", true))
            .executes(context ->
                TownCommands.asPlayer(context, player -> panels.settings(player, center(player))));
    all.then(switches("friends", RoomEdit.Setting.FRIENDS));
    all.then(switches("town", RoomEdit.Setting.TOWN));
    all.then(switches("townmove", RoomEdit.Setting.MOVE));
    root.then(all);
    root.then(
        Commands.literal("undo").executes(context -> TownCommands.asPlayer(context, edits::undo)));
    root.then(
        Commands.literal("repeat")
            .executes(context -> TownCommands.asPlayer(context, this::start)));
    root.then(
        Commands.literal("area")
            .executes(context ->
                TownCommands.asPlayer(
                    context,
                    player ->
                        edits
                            .last(player)
                            .ifPresentOrElse(
                                invite -> panels.area(player, invite, center(player)),
                                () -> error(player, TownsCopy.workshopFirst())))));
    root.then(
        Commands.literal("done").executes(context -> TownCommands.asPlayer(context, this::done)));
    root.then(
        Commands.literal("dismiss")
            .executes(context -> TownCommands.asPlayer(context, this::cancel)));
    root.then(
        Commands.literal("cancel")
            .executes(context -> TownCommands.asPlayer(context, this::cancel))
            .then(
                Commands.argument(TOKEN, word())
                    .executes(context ->
                        TownCommands.asPlayer(
                            context,
                            player ->
                                edits
                                    .reviews()
                                    .respond(player, getString(context, TOKEN), false)))));
    root.then(
        Commands.literal("apply")
            .then(
                Commands.argument(TOKEN, word())
                    .executes(context ->
                        TownCommands.asPlayer(
                            context,
                            player ->
                                edits
                                    .reviews()
                                    .respond(player, getString(context, TOKEN), true)))));
    return root;
  }

  private LiteralArgumentBuilder<CommandSourceStack> switches(
      String name, RoomEdit.Setting setting) {
    var branch = Commands.literal(name);
    for (var mode : List.of("on", "off")) {
      var on = mode.equals("on");
      branch.then(
          Commands.literal(mode)
              .executes(context ->
                  TownCommands.asPlayer(
                      context,
                      player -> panels.setting(player, setting, on, LockArea.here(player))))
              .then(
                  Commands.argument(OPTIONS, greedyString())
                      .executes(context ->
                          TownCommands.asPlayer(
                              context,
                              player -> {
                                var options = getString(context, OPTIONS);
                                var origin =
                                    options.startsWith("radius ")
                                        ? center(player)
                                        : LockArea.here(player).center();
                                LockArea.parse(origin, options)
                                    .ifPresentOrElse(
                                        scope -> panels.setting(player, setting, on, scope),
                                        () -> error(player, TownsCopy.workshopInvalid()));
                              }))));
    }
    return branch;
  }

  private LiteralArgumentBuilder<CommandSourceStack> area(String name, boolean remove) {
    return Commands.literal(name)
        .then(
            Commands.argument(NAME, word())
                .suggests(TownCommands::suggestOnline)
                .executes(context ->
                    TownCommands.asPlayer(
                        context, player -> bulk(player, getString(context, NAME), remove, "")))
                .then(
                    Commands.argument(OPTIONS, greedyString())
                        .executes(context ->
                            TownCommands.asPlayer(
                                context,
                                player ->
                                    bulk(
                                        player,
                                        getString(context, NAME),
                                        remove,
                                        getString(context, OPTIONS))))));
  }

  private BlockPos center(Player player) {
    var block = player.getTargetBlockExact(LookedAtLock.REACH, FluidCollisionMode.NEVER);
    return block != null && target(player).isPresent()
        ? LockGuard.position(block)
        : LockArea.here(player).center();
  }

  private record Choice(Optional<LockGrant> right, Optional<Duration> time, String area) {
    LockInvitation invite(PlayerRef target) {
      return new LockInvitation(target, right, time);
    }
  }

  private static Choice parse(String text, boolean remove) {
    if (remove) return new Choice(Optional.empty(), Optional.empty(), text);
    var words = new ArrayDeque<>(List.of(text.trim().split("\\s+")));
    var grant =
        switch (words.getFirst()) {
          case "move", "manage" -> LockGrant.MANAGE;
          case "admin" -> LockGrant.ADMIN;
          default -> LockGrant.USE;
        };
    if (grant != LockGrant.USE || "open".equals(words.getFirst())) words.removeFirst();
    Optional<Duration> time = Optional.empty();
    if ("30m".equals(words.peekFirst())) time = Optional.of(Duration.ofMinutes(30));
    if ("1d".equals(words.peekFirst())) time = Optional.of(Duration.ofDays(1));
    if (time.isPresent()) words.removeFirst();
    return new Choice(Optional.of(grant), time, String.join(" ", words));
  }

  private void bulk(Player player, String name, boolean remove, String options) {
    var choice = parse(options, remove);
    var center =
        choice.area().startsWith("radius ") ? center(player) : LockArea.here(player).center();
    var scope = LockArea.parse(center, choice.area());
    if (scope.isEmpty()) {
      error(player, TownsCopy.workshopInvalid());
      return;
    }
    names.resolve(
        player,
        name,
        target -> {
          if (!player.isOnline() || !center.world().equals(player.getWorld().getName())) return;
          if (choice.area().isEmpty()) panels.filter(player, choice.invite(target), scope.get());
          else panels.preview(player, choice.invite(target), scope.get());
        });
  }

  void single(Player player, String name, String options, boolean remove) {
    var choice = parse(options, remove);
    if (!choice.area().isEmpty()) {
      error(player, TownsCopy.workshopInvalid());
      return;
    }
    targeted(
        player,
        lock ->
            names.resolve(
                player,
                name,
                target -> {
                  if (player.isOnline()
                      && lock.blocks().stream()
                          .allMatch(pos -> pos.world().equals(player.getWorld().getName()))) {
                    panels.single(player, lock, choice.invite(target));
                  }
                }));
  }

  private void start(Player player) {
    var invite = edits.last(player);
    if (invite.isEmpty()) {
      error(player, TownsCopy.workshopFirst());
      return;
    }
    edits.reviews().forget(player);
    select(player, invite.get(), new HashMap<>());
  }

  private void select(Player player, LockInvitation invite, Map<UUID, Lock> selection) {
    sessions.put(
        player.getUniqueId(),
        new Hand(invite, player.getWorld().getUID(), service.now().plusSeconds(120), selection));
    player.sendMessage(
        Notices.info(Notices.LOCKS, TownsCopy.workshopSelect(selection.size()))
            .append(button(TownsCopy.workshopDone(), "/lock done"))
            .append(button(TownsCopy.workshopCancel(), "/lock cancel")));
  }

  private Optional<Hand> session(Player player) {
    return Optional.ofNullable(sessions.get(player.getUniqueId()))
        .filter(hand ->
            hand.world().equals(player.getWorld().getUID())
                && service.now().isBefore(hand.until()));
  }

  @EventHandler(priority = EventPriority.LOWEST)
  public void click(PlayerInteractEvent event) {
    var player = event.getPlayer();
    var clicked = event.getClickedBlock();
    if (clicked == null
        || event.getAction() != Action.RIGHT_CLICK_BLOCK
        || session(player).isEmpty()) return;
    event.setCancelled(true);
    if (event.getHand() != EquipmentSlot.HAND) return;
    var hand = session(player).orElseThrow();
    var found = service.book().lockAt(LockGuard.position(clicked));
    if (found.isEmpty()
        || !LockBatch.editable(player.getUniqueId(), found.get())
        || found.get().sharing().onlyMe()
        || !edits.available(found.get())) {
      error(player, TownsCopy.workshopLook());
      return;
    }
    var lock = found.get();
    if (hand.selection().remove(lock.id()) == null) hand.selection().put(lock.id(), lock);
    select(player, hand.invite(), hand.selection());
  }

  private void done(Player player) {
    var active = session(player);
    sessions.remove(player.getUniqueId());
    if (active.isEmpty() || !active.get().selection().values().stream().allMatch(edits::matches)) {
      error(player, TownsCopy.workshopStale());
      return;
    }
    var hand = active.get();
    edits.hand(player, hand.invite(), List.copyOf(hand.selection().values()));
  }

  private void cancel(Player player) {
    sessions.remove(player.getUniqueId());
    edits.reviews().forget(player);
    player.sendMessage(Notices.info(Notices.LOCKS, TownsCopy.workshopCancelled()));
  }

  @EventHandler
  public void quit(PlayerQuitEvent event) {
    forget(event.getPlayer());
  }

  @EventHandler
  public void world(PlayerChangedWorldEvent event) {
    forget(event.getPlayer());
  }

  private void forget(Player player) {
    sessions.remove(player.getUniqueId());
    edits.forget(player);
  }
}
