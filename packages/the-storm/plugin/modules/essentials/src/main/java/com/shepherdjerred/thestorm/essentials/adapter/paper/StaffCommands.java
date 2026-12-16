package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;
import static java.util.Objects.requireNonNull;

import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.StaffState;
import com.shepherdjerred.thestorm.essentials.app.StaffStore;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

/** Staff command authorization, flags, durable audit and destructive-action confirmation. */
final class StaffCommands {
  private static final Set<String> CONFIRMED =
      Set.of(
          "tpall",
          "tpaall",
          "kickall",
          "remove",
          "kill",
          "sudo",
          "nuke",
          "antioch",
          "break",
          "bigtree",
          "tree",
          "burn",
          "ice",
          "lightning",
          "fireball",
          "firework",
          "beezooka",
          "kittycannon");
  private static final Set<String> POSITION_CONFIRMATIONS =
      Set.of(
          "break",
          "bigtree",
          "tree",
          "ice",
          "lightning",
          "fireball",
          "firework",
          "antioch",
          "nuke",
          "beezooka",
          "kittycannon");

  record Pending(String input, List<String> targets, Instant expires) {}

  /** A staff command's handler; its usage and aliases live in the command catalog. */
  record Definition(Consumer<Request> handler) {}

  record Shortcut(String targetCommand, String fixedArgs) {}

  record Request(
      StaffCommands tools,
      CommandSender actor,
      String command,
      String input,
      List<String> arguments) {
    Request(StaffCommands tools, CommandSender actor, String command, String input) {
      this(
          tools,
          actor,
          command,
          input,
          input.isBlank() ? List.of() : List.of(input.trim().split("\\s+")));
    }

    String[] words() {
      return arguments.toArray(String[]::new);
    }

    String word(int index) {
      var args = words();
      if (index >= args.length)
        throw new IllegalArgumentException(EssentialsCopy.adminStaffUsage(tools.usage(command)));
      return args[index];
    }

    Player self() {
      if (actor instanceof Player player) return player;
      throw new IllegalArgumentException(EssentialsCopy.adminStaffInGameOnly());
    }

    Player target(int index) {
      return index >= words().length ? self() : tools.player(actor, word(index));
    }

    void others(Player target) {
      requireOthers(actor, command, target);
    }

    static void requireOthers(CommandSender actor, String command, Player target) {
      if (!allowsOthers(actor, command, target))
        throw new IllegalArgumentException(EssentialsCopy.adminStaffNoPermission());
    }

    static boolean allowsOthers(CommandSender actor, String command, Player target) {
      return target.equals(actor)
          || actor.hasPermission("thestorm.essentials." + command + ".others");
    }

    void require(String permission) {
      if (!actor.hasPermission(permission))
        throw new IllegalArgumentException(EssentialsCopy.adminStaffNoPermission());
    }

    void say(String text) {
      actor.sendMessage(Component.text(text));
    }

    void save(List<StaffStore.Entry> entries, Runnable action) {
      tools.complete(
          actor,
          tools.state.commit(entries, tools.audit(this)),
          _ -> {
            require("thestorm.essentials." + command);
            action.run();
          });
    }

    int number(int index, int min, int max) {
      var value = Integer.parseInt(word(index));
      if (value < min || value > max)
        throw new IllegalArgumentException(EssentialsCopy.adminStaffNumberRange(min, max));
      return value;
    }
  }

  final ModuleContext context;
  final StaffState state;
  final ExpansionSettings settings;
  private final GuardRegistry guards;
  private final Protection protection;
  private final SealedWorlds sealed;
  private final Map<String, Definition> definitions = new HashMap<>();
  private final Map<String, String> guestUsages = new HashMap<>();
  private final Map<String, Shortcut> shortcuts = new HashMap<>();
  private final Map<CommandSender, Pending> pending = new HashMap<>();
  private final List<Permission> permissions = new ArrayList<>();

  StaffCommands(ModuleContext context, StaffState state, EssentialsPaper.App app) {
    this.context = context;
    this.state = state;
    settings = context.services().require(ExpansionSettings.class);
    guards = app.guards();
    protection = app.protection();
    sealed = app.sealed();
  }

  void add(String name, Consumer<Request> handler) {
    if (definitions.putIfAbsent(name, new Definition(handler)) != null)
      throw new IllegalStateException("Duplicate command: " + name);
    permission(name);
    permission(name + ".others");
  }

  /**
   * A staff form of a player command: the player command owns the root and attaches {@link
   * #arguments} for staff, so each label has one owner. The staff form keeps the staff permission,
   * flag, audit and sealed-world checks.
   */
  void addUnder(String usage, Consumer<Request> handler) {
    var name = usage.split(" ", 2)[0];
    add(name, handler);
    guestUsages.put(name, usage);
  }

  /** The staff argument branch of {@code name}, for a root registered elsewhere. */
  RequiredArgumentBuilder<CommandSourceStack, String> arguments(String name) {
    if (!guestUsages.containsKey(name))
      throw new IllegalStateException("No staff form is registered under /" + name);
    return staffArguments(name).requires(source -> allowed(source, name));
  }

  private boolean allowed(CommandSourceStack source, String name) {
    return state.ready() && source.getSender().hasPermission("thestorm.essentials." + name);
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> staffArguments(String name) {
    return argument("arguments", greedyString())
        .suggests(StaffSuggestions.forUsage(usage(name)))
        .executes(command ->
            invoke(
                command.getSource().getSender(),
                name,
                command.getArgument("arguments", String.class)));
  }

  void shortcut(String alias, String targetCommand, String fixedArgs) {
    if (shortcuts.putIfAbsent(alias, new Shortcut(targetCommand, fixedArgs)) != null)
      throw new IllegalStateException("Duplicate shortcut: " + alias);
  }

  /** Staff syntax without the leading slash. */
  String usage(String name) {
    var guestUsage = guestUsages.get(name);
    if (guestUsage != null) return guestUsage;
    var entry =
        context
            .services()
            .require(CatalogCommands.class)
            .catalog()
            .find(name)
            .orElseThrow(() -> new IllegalStateException("/" + name + " is not in the catalog"));
    return entry.usage().getFirst().syntax().substring(1);
  }

  /** Whether {@code name} is one of the staff tools, which the staff rollout flag gates. */
  boolean defines(String name) {
    return (definitions.containsKey(name) && !guestUsages.containsKey(name))
        || shortcuts.containsKey(name);
  }

  void permission(String suffix) {
    var name = "thestorm.essentials." + suffix;
    var manager = context.plugin().getServer().getPluginManager();
    if (manager.getPermission(name) != null) return;
    var permission = new Permission(name, "Staff: " + suffix, PermissionDefault.OP);
    manager.addPermission(permission);
    permissions.add(permission);
  }

  void register(CommandRegistrar commands) {
    definitions.forEach((name, definition) -> {
      if (guestUsages.containsKey(name)) return;
      commands.register(
          literal(name)
              .requires(source -> allowed(source, name))
              .executes(command -> invoke(command.getSource().getSender(), name, ""))
              .then(staffArguments(name))
              .build());
    });
    shortcuts.forEach((alias, shortcut) ->
        commands.register(
            literal(alias)
                .requires(source ->
                    state.ready()
                        && source
                            .getSender()
                            .hasPermission("thestorm.essentials." + shortcut.targetCommand()))
                .executes(command ->
                    invoke(
                        command.getSource().getSender(),
                        shortcut.targetCommand(),
                        shortcut.fixedArgs()))
                .then(
                    argument("arguments", greedyString())
                        .suggests(StaffSuggestions.forUsage(usage(alias)))
                        .executes(command -> {
                          var extra = command.getArgument("arguments", String.class);
                          var combined =
                              extra.isBlank()
                                  ? shortcut.fixedArgs()
                                  : shortcut.fixedArgs() + " " + extra;
                          return invoke(
                              command.getSource().getSender(), shortcut.targetCommand(), combined);
                        }))
                .build()));
  }

  void stop() {
    permissions.forEach(context.plugin().getServer().getPluginManager()::removePermission);
    pending.clear();
  }

  private int invoke(CommandSender actor, String name, String input) {
    if (!(actor instanceof Player)
        && context.plugin().getServer().getCommandMap().getCommand("minecraft:" + name) != null) {
      return context
              .plugin()
              .getServer()
              .dispatchCommand(actor, "minecraft:" + name + (input.isBlank() ? "" : " " + input))
          ? 1
          : 0;
    }
    return staffInvoke(actor, name, input);
  }

  private int staffInvoke(CommandSender actor, String name, String input) {
    var id = actor instanceof Player player ? player.getUniqueId() : new UUID(0, 0);
    complete(
        actor,
        context.services().require(ManagedGameplay.class).enabled(ManagedGameplay.STAFF, id),
        enabled -> {
          if (!enabled) {
            actor.sendMessage(Component.text(EssentialsCopy.adminStaffNotEnabled()));
            return;
          }
          var request = new Request(this, actor, name, input);
          request.require("thestorm.essentials." + name);
          if (actor instanceof Player player && sealed.isSealed(player.getWorld()))
            throw new IllegalArgumentException(EssentialsCopy.adminStaffSealedWorld());
          if (!confirm(request)) return;
          var targets = snapshot(request);
          complete(
              actor,
              state.commit(List.of(), audit(request)),
              _ -> {
                request.require("thestorm.essentials." + name);
                if (CONFIRMED.contains(name) && !targets.equals(snapshot(request)))
                  throw new IllegalArgumentException(EssentialsCopy.adminStaffTargetsChanged());
                requireNonNull(definitions.get(name)).handler().accept(request);
              });
        });
    return 1;
  }

  private boolean confirm(Request request) {
    if (!CONFIRMED.contains(request.command())) return true;
    var input = request.command() + " " + request.input();
    var targets = snapshot(request);
    var previous = pending.remove(request.actor());
    var now = context.time().instant();
    pending.entrySet().removeIf(entry -> !now.isBefore(entry.getValue().expires()));
    if (previous != null
        && previous.input().equals(input)
        && previous.targets().equals(targets)
        && now.isBefore(previous.expires())) return true;
    pending.put(
        request.actor(),
        new Pending(input, targets, now.plusSeconds(settings.confirmationSeconds())));
    request.say(EssentialsCopy.adminStaffConfirmPrompt(input, settings.confirmationSeconds()));
    return false;
  }

  private StaffStore.Audit audit(Request request) {
    return new StaffStore.Audit(
        request.actor() instanceof Player player ? player.getUniqueId().toString() : "console",
        request.command(),
        CONFIRMED.contains(request.command())
            ? request.input() + " targets=" + String.join(",", snapshot(request))
            : request.input().isBlank() ? "self" : request.input(),
        context.time().instant());
  }

  boolean available(Player player, String permission) {
    return player.isOnline()
        && player.hasPermission("thestorm.essentials." + permission)
        && !sealed.isSealed(player.getWorld());
  }

  private List<String> snapshot(Request request) {
    var targets = new ArrayList<String>();
    context
        .plugin()
        .getServer()
        .getOnlinePlayers()
        .forEach(player -> targets.add(player.getUniqueId().toString()));
    if (request.actor() instanceof Player player) {
      if (POSITION_CONFIRMATIONS.contains(request.command())) {
        targets.add("origin:" + exactPosition(Positions.current(player)));
        var block =
            player.getTargetBlockExact(
                settings.effectRadius(), org.bukkit.FluidCollisionMode.ALWAYS);
        if (block != null) targets.add("block:" + exactPosition(block.getLocation()));
      }
      if (Set.of("remove", "kill").contains(request.command()))
        player
            .getNearbyEntities(
                settings.effectRadius(), settings.effectRadius(), settings.effectRadius())
            .forEach(entity -> targets.add(entity.getUniqueId().toString()));
    }
    return targets.stream().sorted().toList();
  }

  private static String exactPosition(Location location) {
    return location.getWorld().getUID()
        + ":"
        + location.getX()
        + ","
        + location.getY()
        + ","
        + location.getZ()
        + ","
        + location.getYaw()
        + ","
        + location.getPitch();
  }

  Player player(CommandSender actor, String name) {
    var target =
        PlayerHandles.online(
                context.plugin().getServer(), context.services().find(Nicknames.class), name)
            .orElse(null);
    if (target == null || !PlayerVisibility.visibleTo(actor, target))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffPlayerNotOnline());
    if (sealed.isSealed(target.getWorld()))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffPlayerWorldSealed());
    return target;
  }

  void build(Request request, Location location) {
    if (sealed.isSealed(location) || !location.getWorld().getWorldBorder().isInside(location))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffLocationUnavailable());
    if (protection.check(request.self().getUniqueId(), ProtectedAction.BUILD, location)
        instanceof Decision.Denied(var reason))
      throw new IllegalArgumentException(
          EssentialsCopy.adminStaffProtectionRefused(
              net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                  .serialize(reason)));
  }

  void teleport(Request request, Player mover, Location location, boolean override) {
    if (!Double.isFinite(location.getX())
        || !Double.isFinite(location.getY())
        || !Double.isFinite(location.getZ())
        || !location.getWorld().getWorldBorder().isInside(location))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffDestinationOutsideBorder());
    if (location.getY() < location.getWorld().getMinHeight()
        || location.getY() >= location.getWorld().getMaxHeight())
      throw new IllegalArgumentException(EssentialsCopy.adminStaffDestinationOutsideHeight());
    complete(
        request.actor(),
        location.getWorld().getChunkAtAsync(location),
        _ -> safeTeleport(request, mover, location, override));
  }

  private void safeTeleport(Request request, Player mover, Location destination, boolean override) {
    var location =
        SafeLocations.nearestSafe(destination)
            .orElseThrow(
                () -> new IllegalArgumentException(EssentialsCopy.adminStaffNoSafeLanding()));
    request.require("thestorm.essentials." + request.command());
    if (sealed.isSealed(mover.getWorld()) || sealed.isSealed(location))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffWorldSealed());
    if (!mover.isOnline())
      throw new IllegalArgumentException(EssentialsCopy.adminStaffPlayerLeft());
    if (override) request.require("thestorm.essentials.teleport.override");
    else {
      var refusal = guards.check(mover.getUniqueId(), location);
      if (refusal.isPresent()) {
        request.actor().sendMessage(refusal.orElseThrow());
        return;
      }
      if (protection.check(mover.getUniqueId(), ProtectedAction.TELEPORT_INTO, location)
          instanceof Decision.Denied(var reason)) {
        request.actor().sendMessage(reason);
        return;
      }
    }
    if (!location.getWorld().getWorldBorder().isInside(location))
      throw new IllegalArgumentException(EssentialsCopy.adminStaffDestinationOutsideBorder());
    complete(
        request.actor(),
        mover.teleportAsync(location),
        moved ->
            request.say(
                moved
                    ? EssentialsCopy.adminStaffTeleported(mover.getName())
                    : EssentialsCopy.adminStaffTeleportRefused()));
  }

  <T> void complete(CommandSender actor, CompletableFuture<T> future, Consumer<T> action) {
    var _ =
        future.whenCompleteAsync(
            (value, failure) -> {
              if (actor instanceof Player player && !player.isOnline()) return;
              if (failure != null) {
                context.logger().error("Staff operation failed", failure);
                actor.sendMessage(Component.text(EssentialsCopy.adminStaffRequestFailed()));
                return;
              }
              try {
                action.accept(value);
              } catch (IllegalArgumentException invalid) {
                actor.sendMessage(Component.text(requireNonNull(invalid.getMessage())));
              } catch (RuntimeException runtimeFailure) {
                context.logger().error("Staff command failed", runtimeFailure);
                actor.sendMessage(Component.text(EssentialsCopy.adminStaffCommandFailed()));
              }
            },
            context.scheduler().mainThread());
  }
}
