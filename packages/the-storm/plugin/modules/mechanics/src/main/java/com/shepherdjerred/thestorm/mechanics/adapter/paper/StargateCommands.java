package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.string;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.mechanics.app.StargateAccess;
import com.shepherdjerred.thestorm.mechanics.app.StargateBook;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import io.papermc.paper.command.brigadier.Commands;
import java.util.HashSet;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** Commands for naming networks and managing private network invitations. */
final class StargateCommands {
  private final ModuleContext context;
  private final StargateBook book;
  private final StargateAccess access;
  private final TownMembership towns;
  private final PlayerDirectory players;
  private final StargatePortals portals;
  private final Protection protection;
  private final StargateLimitText limitText;

  StargateCommands(
      ModuleContext context, StargateBook book, StargateAccess access, StargatePortals portals) {
    this.context = context;
    this.book = book;
    this.access = access;
    this.towns = context.services().require(TownMembership.class);
    this.players = context.services().require(PlayerDirectory.class);
    this.portals = portals;
    this.limitText = new StargateLimitText(access.limits());
    this.protection = context.services().require(Protection.class);
  }

  void register(CommandRegistrar commands) {
    var root = Commands.literal("stargate").executes(call -> help(call.getSource().getSender()));
    new StargateDirectory(book, access, portals).attach(root);
    var network = Commands.literal("network");
    var create = Commands.literal("create");
    for (var kind : new String[] {"public", "private", "town"}) {
      create.then(
          Commands.literal(kind)
              .then(
                  Commands.argument("name", string())
                      .executes(call ->
                          create(call.getSource().getSender(), kind, getString(call, "name")))));
    }
    network.then(create);
    for (var verb : new String[] {"invite", "uninvite"}) {
      network.then(
          Commands.literal(verb)
              .then(
                  Commands.argument("network", string())
                      .then(
                          Commands.argument("player", word())
                              .suggests(PlayerNameSuggestions::online)
                              .executes(call ->
                                  invite(
                                      call.getSource().getSender(),
                                      getString(call, "network"),
                                      getString(call, "player"),
                                      verb.equals("invite"))))));
    }
    root.then(network);
    root.then(
        Commands.literal("remove")
            .then(
                Commands.argument("network", string())
                    .then(
                        Commands.argument("gate", string())
                            .executes(call ->
                                remove(
                                    call.getSource().getSender(),
                                    getString(call, "network"),
                                    getString(call, "gate"))))));
    commands.register(root.build());
  }

  private int help(CommandSender sender) {
    for (var line : MechanicsCopy.stargateCommandHelp()) {
      sender.sendMessage(HouseStyle.info(MechanicsCopy.noticeLabel(), Component.text(line)));
    }
    if (sender instanceof Player player
        && book.ready()
        && access.tracks().isLoaded(player.getUniqueId())) {
      sender.sendMessage(
          HouseStyle.info(
              MechanicsCopy.noticeLabel(),
              Component.text(
                  limitText.status(access.level(player), book.gateCount(player.getUniqueId())))));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int remove(CommandSender sender, String networkName, String gateName) {
    if (!(sender instanceof Player player))
      return fail(sender, MechanicsCopy.stargateCommandRemovePlayersOnly());
    if (!book.ready()) return fail(sender, MechanicsCopy.stargateBusy());
    var network = book.registry().network(networkName);
    if (network.isEmpty()) return fail(sender, MechanicsCopy.stargateCommandNoSuchNetwork());
    var gate = book.registry().gate(network.orElseThrow().id(), gateName);
    var ownsGate = gate.filter(value -> player.getUniqueId().equals(value.ownerId())).isPresent();
    if (!ownsGate && !access.mayUse(player, network.orElseThrow().access())) {
      return fail(sender, MechanicsCopy.stargateCommandNoSuchNetwork());
    }
    if (gate.isEmpty()) return fail(sender, MechanicsCopy.stargateCommandNoSuchGate());
    var value = gate.orElseThrow();
    if (!ownsGate) return fail(sender, MechanicsCopy.stargateCommandCannotManageGate());
    var world = context.plugin().getServer().getWorld(value.worldId());
    if (world == null || !portals.canRemove(value)) {
      return fail(sender, MechanicsCopy.stargateCommandCloseBeforeRemoving());
    }
    var grid = new PaperGrid(world);
    var cells = new java.util.ArrayList<>(value.frame().frameBlocks());
    cells.addAll(value.frame().interior());
    cells.add(value.sign());
    cells.add(value.button());
    if (!new Guard(protection).cells(player.getUniqueId(), grid, cells).isAllowed()) {
      return fail(sender, MechanicsCopy.stargateCommandCannotChangeBlocks());
    }
    complete(
        player, book.deleteGate(value.id()), MechanicsCopy.stargateCommandRemoved(value.name()));
    return Command.SINGLE_SUCCESS;
  }

  private int create(CommandSender sender, String kind, String name) {
    if (!portals.enabled()) return fail(sender, MechanicsCopy.stargateUnavailable());
    if (!(sender instanceof Player player))
      return fail(sender, MechanicsCopy.stargateCommandCreatePlayersOnly());
    if (!book.ready()) return fail(sender, MechanicsCopy.stargateBusy());
    NetworkAccess policy;
    switch (kind) {
      case "public" -> policy = new NetworkAccess.Public();
      case "private" ->
          policy = new NetworkAccess.Private(player.getUniqueId(), java.util.Set.of());
      case "town" -> {
        var town = towns.townIdOf(player.getUniqueId());
        if (town.isEmpty()) return fail(sender, MechanicsCopy.stargateCommandNeedTown());
        policy = new NetworkAccess.Town(town.orElseThrow());
      }
      default -> throw new IllegalArgumentException("unknown network kind: " + kind);
    }
    if (!access.mayCreate(player, policy)) return fail(sender, limitText.needsLevel());
    try {
      var id = new UUID(context.random().nextLong(), context.random().nextLong());
      var value = new StargateNetwork(id, name, policy);
      complete(
          player,
          book.createNetwork(value),
          MechanicsCopy.stargateCommandNetworkCreated(value.name()));
      return Command.SINGLE_SUCCESS;
    } catch (IllegalArgumentException | IllegalStateException error) {
      return fail(sender, MechanicsCopy.stargateCommandInvalidNetworkName());
    }
  }

  private int invite(CommandSender sender, String name, String playerName, boolean add) {
    if (!portals.enabled()) return fail(sender, MechanicsCopy.stargateUnavailable());
    if (!(sender instanceof Player player))
      return fail(sender, MechanicsCopy.stargateCommandInvitePlayersOnly());
    if (!book.ready()) return fail(sender, MechanicsCopy.stargateBusy());
    var network = book.registry().network(name);
    if (network.isEmpty() || !network.orElseThrow().access().mayInvite(player.getUniqueId())) {
      return fail(sender, MechanicsCopy.stargateCommandPrivateOwnerOnly());
    }
    var networkId = network.orElseThrow().id();
    var _ =
        players
            .byName(playerName)
            .whenCompleteAsync(
                (found, error) -> {
                  if (!player.isOnline()) return;
                  if (error != null) {
                    context.logger().error("Could not look up a Stargate invitee", error);
                    fail(player, MechanicsCopy.stargateCommandLookupFailed());
                  } else if (found.isEmpty()) {
                    fail(player, MechanicsCopy.stargateCommandPlayerNeverJoined());
                  } else {
                    applyInvite(player, networkId, found.orElseThrow(), add);
                  }
                },
                context.scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private void applyInvite(
      Player player,
      UUID networkId,
      com.shepherdjerred.thestorm.core.players.KnownPlayer invitee,
      boolean add) {
    if (!portals.enabled()) {
      fail(player, MechanicsCopy.stargateUnavailable());
      return;
    }
    if (!book.ready()) {
      fail(player, MechanicsCopy.stargateBusy());
      return;
    }
    var network = book.registry().network(networkId);
    if (network.isEmpty()
        || !(network.orElseThrow().access()
            instanceof NetworkAccess.Private(var owner, var members))
        || !owner.equals(player.getUniqueId())) {
      fail(player, MechanicsCopy.stargateCommandNoLongerManageNetwork());
      return;
    }
    var next = new HashSet<>(members);
    if (add) next.add(invitee.uuid());
    else next.remove(invitee.uuid());
    complete(
        player,
        book.replaceInvitations(networkId, next),
        add
            ? MechanicsCopy.stargateCommandInvited(invitee.lastName())
            : MechanicsCopy.stargateCommandUninvited(invitee.lastName()));
  }

  private void complete(Player player, CompletableFuture<Void> pending, String success) {
    var _ =
        pending.whenCompleteAsync(
            (ignored, failure) -> {
              if (failure != null) {
                context.logger().error("Could not save Stargate state", failure);
                if (player.isOnline()) fail(player, MechanicsCopy.stargateCommandSaveFailed());
              } else if (player.isOnline()) {
                player.sendMessage(
                    HouseStyle.info(MechanicsCopy.noticeLabel(), Component.text(success)));
              }
            },
            context.scheduler().mainThread());
  }

  private static int fail(CommandSender sender, String message) {
    sender.sendMessage(HouseStyle.info(MechanicsCopy.noticeLabel(), Component.text(message)));
    return 0;
  }
}
