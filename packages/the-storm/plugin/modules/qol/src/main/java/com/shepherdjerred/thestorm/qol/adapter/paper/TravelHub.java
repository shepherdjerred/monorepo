package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.core.world.WorldExits;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import com.shepherdjerred.thestorm.qol.domain.travel.HubPoint;
import com.shepherdjerred.thestorm.qol.domain.travel.TravelConfig;
import com.shepherdjerred.thestorm.qol.domain.travel.TravelDestination;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityPortalEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * The travel hub at the main spawn: Stargate-style walk-in gates and {@code /worlds}. A wilderness
 * destination is a random teleport; any other arrives at its world's spawn as a warp. Essentials
 * owns the travel policy for both.
 */
final class TravelHub implements Listener {

  private final ModuleContext context;
  private final TravelConfig config;
  private final RtpFlow flow;
  private final TeleportTravel travel;
  private final ChunkTickets tickets;
  private final SealedWorlds sealed;
  private final WorldExits exits;
  private final Dialog dialog;
  private final Map<UUID, String> inside = new HashMap<>();

  TravelHub(ModuleContext context, TravelConfig config, RtpFlow flow) {
    this(context, config, flow, null);
  }

  TravelHub(
      ModuleContext context,
      TravelConfig config,
      RtpFlow flow,
      @org.jspecify.annotations.Nullable Dialog customDialog) {
    this.context = context;
    this.config = config;
    this.flow = flow;
    this.travel = context.services().require(TeleportTravel.class);
    this.tickets = context.services().require(ChunkTickets.class);
    this.sealed = context.services().require(SealedWorlds.class);
    this.exits = context.services().require(WorldExits.class);
    validate(context, config);
    this.dialog = customDialog != null ? customDialog : dialog(config);
  }

  /**
   * Registers {@code /worlds} and its catalog aliases. The Multiverse-style labels keep their own
   * shapes, so every label is its own command.
   */
  void register(CommandRegistrar commands) {
    commands.registerEachLabel(
        "worlds",
        label ->
            switch (label) {
              case "mv" -> mvCommand().build();
              case "mvtp" -> mvtpCommand().build();
              case "mvl", "mvlist" -> mvListAlias(label).build();
              default -> worldsCommand(label).build();
            });
  }

  private LiteralArgumentBuilder<CommandSourceStack> worldsCommand(String label) {
    return Commands.literal(label)
        .executes(command -> showTravel(command.getSource().getSender()))
        .then(
            Commands.argument("world", StringArgumentType.greedyString())
                .suggests(this::suggestDestinations)
                .executes(command ->
                    travelTo(
                        command.getSource().getSender(),
                        StringArgumentType.getString(command, "world"))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> mvCommand() {
    var root =
        Commands.literal("mv")
            .executes(command -> mvOpen(command.getSource().getSender(), "mv", ""));
    for (var listLabel : List.of("list", "l")) {
      root.then(
          Commands.literal(listLabel)
              .executes(command -> mvOpen(command.getSource().getSender(), "mv", listLabel))
              .then(
                  Commands.argument("arguments", StringArgumentType.greedyString())
                      .requires(source -> isMultiverseAdmin(source.getSender()))
                      .executes(command ->
                          forwardToMultiverse(
                              command.getSource().getSender(),
                              "mv",
                              listLabel
                                  + " "
                                  + StringArgumentType.getString(command, "arguments")))));
    }
    root.then(
        Commands.literal("tp")
            .executes(command -> mvOpen(command.getSource().getSender(), "mv", "tp"))
            .then(
                Commands.argument("world", StringArgumentType.greedyString())
                    .suggests(this::suggestDestinations)
                    .executes(command ->
                        mvTeleport(
                            command.getSource().getSender(),
                            "mv",
                            "tp ",
                            StringArgumentType.getString(command, "world")))));
    root.then(
        Commands.argument("arguments", StringArgumentType.greedyString())
            .requires(source -> isMultiverseAdmin(source.getSender()))
            .executes(command ->
                forwardToMultiverse(
                    command.getSource().getSender(),
                    "mv",
                    StringArgumentType.getString(command, "arguments"))));
    return root;
  }

  private LiteralArgumentBuilder<CommandSourceStack> mvtpCommand() {
    return Commands.literal("mvtp")
        .executes(command -> mvOpen(command.getSource().getSender(), "mvtp", ""))
        .then(
            Commands.argument("world", StringArgumentType.greedyString())
                .suggests(this::suggestDestinations)
                .executes(command ->
                    mvTeleport(
                        command.getSource().getSender(),
                        "mvtp",
                        "",
                        StringArgumentType.getString(command, "world"))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> mvListAlias(String label) {
    return Commands.literal(label)
        .executes(command -> mvOpen(command.getSource().getSender(), label, ""))
        .then(
            Commands.argument("arguments", StringArgumentType.greedyString())
                .requires(source -> isMultiverseAdmin(source.getSender()))
                .executes(command ->
                    forwardToMultiverse(
                        command.getSource().getSender(),
                        label,
                        StringArgumentType.getString(command, "arguments"))));
  }

  private int mvOpen(CommandSender sender, String label, String arguments) {
    if (isMultiverseAdmin(sender)) {
      return forwardToMultiverse(sender, label, arguments);
    }
    return showTravel(sender);
  }

  private int mvTeleport(CommandSender sender, String label, String prefix, String target) {
    if (isMultiverseAdmin(sender)) {
      return forwardToMultiverse(sender, label, prefix + target);
    }
    return travelTo(sender, target);
  }

  private int forwardToMultiverse(CommandSender sender, String label, String arguments) {
    var server = context.plugin().getServer();
    var target = "multiverse-core:" + label;
    if (server.getCommandMap().getCommand(target) == null) {
      sender.sendMessage(Messages.error(QolCopy.travelErrorMultiverseUnavailable()));
      return 0;
    }
    var line = arguments.isBlank() ? target : target + " " + arguments;
    return server.dispatchCommand(sender, line) ? Command.SINGLE_SUCCESS : 0;
  }

  static boolean isMultiverseAdmin(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      return true;
    }
    return player.isOp()
        || player.hasPermission("multiverse.*")
        || player.hasPermission("multiverse.core.*")
        || player.hasPermission("multiverse.core.list.worlds")
        || player.hasPermission("multiverse.teleport.self.*");
  }

  private int showTravel(CommandSender sender) {
    if (sender instanceof Player player) {
      player.showDialog(dialog);
    } else {
      sender.sendMessage(Messages.error(QolCopy.commandPlayersOnly()));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int travelTo(CommandSender sender, String rawTarget) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Messages.error(QolCopy.commandPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var trimmed = rawTarget.strip();
    if (trimmed.equalsIgnoreCase("spawn") || trimmed.equalsIgnoreCase(config.hubWorld())) {
      player.performCommand("spawn");
      return Command.SINGLE_SUCCESS;
    }
    var destination = resolveDestination(trimmed);
    if (destination.isPresent()) {
      go(player, destination.get());
      return Command.SINGLE_SUCCESS;
    }
    var available =
        config.destinations().stream().map(TravelDestination::id).collect(Collectors.joining(", "));
    player.sendMessage(Messages.error(QolCopy.travelErrorUnknownWorld(trimmed, available)));
    return Command.SINGLE_SUCCESS;
  }

  private Optional<TravelDestination> resolveDestination(String input) {
    for (var destination : config.destinations()) {
      if (destination.id().equalsIgnoreCase(input)
          || destination.world().equalsIgnoreCase(input)
          || destination.label().equalsIgnoreCase(input)) {
        return Optional.of(destination);
      }
    }
    return Optional.empty();
  }

  private CompletableFuture<Suggestions> suggestDestinations(
      CommandContext<CommandSourceStack> command, SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    for (var destination : config.destinations()) {
      if (destination.id().toLowerCase(Locale.ROOT).startsWith(prefix)) {
        builder.suggest(destination.id());
      }
    }
    if ("spawn".startsWith(prefix)) {
      builder.suggest("spawn");
    }
    return builder.buildFuture();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onMove(PlayerMoveEvent event) {
    if (!event.hasChangedBlock()) {
      return;
    }
    var player = event.getPlayer();
    var to = event.getTo();
    var portal =
        config.portalAt(
            to.getWorld().getName(), new HubPoint(to.getBlockX(), to.getBlockY(), to.getBlockZ()));
    if (portal.isEmpty()) {
      inside.remove(player.getUniqueId());
      return;
    }
    var id = portal.get().id();
    if (id.equals(inside.put(player.getUniqueId(), id))) {
      return;
    }
    go(player, portal.get());
  }

  /** Gates are framed with portal blocks; standing in one never starts a vanilla portal trip. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPortal(PlayerPortalEvent event) {
    if (inGate(event.getFrom())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onEntityPortal(EntityPortalEvent event) {
    if (inGate(event.getFrom())) {
      event.setCancelled(true);
    }
  }

  private boolean inGate(Location at) {
    return config
        .portalAt(
            at.getWorld().getName(), new HubPoint(at.getBlockX(), at.getBlockY(), at.getBlockZ()))
        .isPresent();
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    inside.remove(event.getPlayer().getUniqueId());
  }

  private void go(Player player, TravelDestination destination) {
    com.shepherdjerred.thestorm.core.world.TravelIntents.mark(
        context.services(),
        player.getUniqueId(),
        com.shepherdjerred.thestorm.core.world.TravelRoute.TRAVEL_HUB);
    if (destination.random()) {
      flow.start(player, destination.world(), Optional.empty());
      return;
    }
    if (sealed.isSealed(player.getWorld())) {
      player.sendMessage(Messages.outOfSealed(QolCopy.travelErrorSealedOrigin(), exits, player));
      return;
    }
    var world = context.plugin().getServer().getWorld(destination.world());
    if (world == null) {
      player.sendMessage(Messages.error(closedWorld(player, destination)));
      return;
    }
    travel.warp(player, destination.label(), () -> spawnLanding(world));
  }

  /** Why a generated world that stays closed cannot be visited, in its owner's words. */
  private String closedWorld(Player player, TravelDestination destination) {
    return context
        .services()
        .require(WorldEntry.class)
        .refusal(player.getName(), destination.world())
        .map(refusal -> PlainTextComponentSerializer.plainText().serialize(refusal.message()))
        .orElseThrow();
  }

  private CompletableFuture<Result<TeleportTravel.Landing, Component>> spawnLanding(World world) {
    var spawn = world.getSpawnLocation();
    var chunkX = spawn.getBlockX() >> 4;
    var chunkZ = spawn.getBlockZ() >> 4;
    return world
        .getChunkAtAsync(chunkX, chunkZ)
        .thenApplyAsync(
            chunk -> {
              tickets.hold(world, chunkX, chunkZ);
              return Result.<TeleportTravel.Landing, Component>ok(
                  new TeleportTravel.Landing(
                      new Location(
                          world,
                          spawn.getBlockX() + 0.5,
                          spawn.getY(),
                          spawn.getBlockZ() + 0.5,
                          spawn.getYaw(),
                          spawn.getPitch()),
                      () -> tickets.release(world, chunkX, chunkZ),
                      () -> {}));
            },
            context.scheduler().mainThread());
  }

  private Dialog dialog(TravelConfig config) {
    var options =
        ClickCallback.Options.builder()
            .uses(ClickCallback.UNLIMITED_USES)
            .lifetime(Duration.ofDays(3650))
            .build();
    var buttons = new ArrayList<ActionButton>();
    for (var destination : config.destinations()) {
      buttons.add(
          ActionButton.create(
              Component.text(destination.label()),
              Component.text(destination.description()),
              150,
              DialogAction.customClick(
                  (view, audience) -> {
                    if (audience instanceof Player player) {
                      player.closeDialog();
                      go(player, destination);
                    }
                  },
                  options)));
    }
    var primary = config.destinations().getFirst().label();
    return Dialog.create(factory ->
        factory
            .empty()
            .base(
                DialogBase.builder(Component.text(QolCopy.travelDialogTitle()))
                    .canCloseWithEscape(true)
                    .pause(false)
                    .body(
                        List.of(
                            DialogBody.plainMessage(
                                Component.text(QolCopy.travelDialogBody(primary)))))
                    .build())
            .type(
                DialogType.multiAction(buttons)
                    .columns(2)
                    .exitAction(
                        ActionButton.builder(Component.text(QolCopy.travelDialogExitButton()))
                            .build())
                    .build()));
  }

  private static void validate(ModuleContext context, TravelConfig config) {
    loaded(context, config.hubWorld());
    var worlds = context.services().require(WildWorlds.class);
    var generated = GeneratedWorlds.from(context.services());
    for (var destination : config.destinations()) {
      if (generated.isMissing(destination.world())) continue;
      loaded(context, destination.world());
      if (destination.random()) {
        var wild = worlds.named(destination.world());
        if (wild.isEmpty() || !wild.get().rtp()) {
          throw new IllegalStateException(
              "travel destination " + destination.id() + " is not a random-teleport world");
        }
      }
    }
  }

  private static World loaded(ModuleContext context, String name) {
    var world = context.plugin().getServer().getWorld(name);
    if (world == null) {
      throw new IllegalStateException("travel world " + name + " is not loaded");
    }
    return world;
  }
}
