package com.shepherdjerred.thestorm.war.adapter.paper;

import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/**
 * {@code /battle demo}: starts, joins and stops demo wars. {@code /war} is the War chat channel.
 */
public final class WarCommand {

  private static final String PERMISSION = "thestorm.war.demo";
  private static final int MIN_SIZE = 50;
  private static final int MAX_SIZE = 200;
  private static final String SIZE = "size";

  private final DemoWars wars;
  private final Permission permission =
      new Permission(PERMISSION, WarCopy.permissionDescription(), PermissionDefault.OP);

  public WarCommand(DemoWars wars) {
    this.wars = wars;
  }

  public void registerPermission(PluginManager manager) {
    manager.addPermission(permission);
  }

  public void unregisterPermission(PluginManager manager) {
    manager.removePermission(permission);
  }

  public void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("battle")
            .requires(source -> source.getSender().hasPermission(PERMISSION))
            .then(
                Commands.literal("demo")
                    .then(start("attack", DemoWars.Role.ATTACK))
                    .then(start("defend", DemoWars.Role.DEFEND))
                    .then(start("watch", DemoWars.Role.WATCH))
                    .then(drill())
                    .then(
                        Commands.literal("stop")
                            .executes(run -> wars.stop(run.getSource().getSender()))))
            .build());
  }

  private LiteralArgumentBuilder<CommandSourceStack> drill() {
    return Commands.literal("drill")
        .executes(run -> drill(run.getSource().getSender(), MIN_SIZE))
        .then(
            Commands.argument(SIZE, IntegerArgumentType.integer(MIN_SIZE, MAX_SIZE))
                .executes(run ->
                    drill(run.getSource().getSender(), IntegerArgumentType.getInteger(run, SIZE))));
  }

  private int drill(CommandSender sender, int size) {
    return start(sender, new DemoWars.Request(DemoWars.Role.DRILL, size, Gear.MIXED));
  }

  private LiteralArgumentBuilder<CommandSourceStack> start(String name, DemoWars.Role role) {
    var size = Commands.argument(SIZE, IntegerArgumentType.integer(MIN_SIZE, MAX_SIZE));
    size.executes(run ->
        start(
            run.getSource().getSender(),
            new DemoWars.Request(role, IntegerArgumentType.getInteger(run, SIZE), Gear.MIXED)));
    for (var gear : Gear.values()) {
      size.then(
          Commands.literal(gear.key())
              .executes(run ->
                  start(
                      run.getSource().getSender(),
                      new DemoWars.Request(
                          role, IntegerArgumentType.getInteger(run, SIZE), gear))));
    }
    return Commands.literal(name)
        .executes(run ->
            start(run.getSource().getSender(), new DemoWars.Request(role, MIN_SIZE, Gear.MIXED)))
        .then(size);
  }

  private int start(CommandSender sender, DemoWars.Request request) {
    if (request.role().side() != null && !(sender instanceof Player)) {
      sender.sendMessage(HouseStyle.error(WarCopy.label(), Component.text(WarCopy.playersOnly())));
      return 0;
    }
    return wars.start(sender, request);
  }
}
