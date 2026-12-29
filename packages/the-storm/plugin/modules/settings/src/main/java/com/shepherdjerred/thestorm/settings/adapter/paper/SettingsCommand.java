package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /settings} opens the menu; {@code /settings <key>} shows one value, {@code /settings <key>
 * <value>} changes it and {@code /settings reset <key>} restores its default. Keys and values tab
 * complete to the settings the player may change.
 */
public final class SettingsCommand {

  static final String PERMISSION = "thestorm.settings.use";

  private static final String KEY = "key";
  private static final String VALUE = "value";

  private final PlayerSettings settings;
  private final SettingsMenu menu;
  private final Consumer<Player> web;

  SettingsCommand(PlayerSettings settings, SettingsMenu menu) {
    this(settings, menu, WebSettings::unavailable);
  }

  SettingsCommand(PlayerSettings settings, SettingsMenu menu, Consumer<Player> web) {
    this.settings = settings;
    this.menu = menu;
    this.web = web;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(tree());
  }

  LiteralCommandNode<CommandSourceStack> tree() {
    return Commands.literal("settings")
        .requires(source -> source.getSender().hasPermission(PERMISSION))
        .executes(context -> asPlayer(context, menu::open))
        .then(Commands.literal("web").executes(context -> asPlayer(context, web)))
        .then(
            Commands.literal("reset")
                .then(
                    Commands.argument(KEY, StringArgumentType.word())
                        .suggests(this::suggestKeys)
                        .executes(context ->
                            withSetting(
                                context,
                                (player, setting) ->
                                    settings.change(player, setting, Optional.empty(), () -> {})))))
        .then(
            Commands.argument(KEY, StringArgumentType.word())
                .suggests(this::suggestKeys)
                .executes(context -> withSetting(context, this::show))
                .then(
                    Commands.argument(VALUE, StringArgumentType.word())
                        .suggests(this::suggestValues)
                        .executes(context ->
                            withSetting(
                                context,
                                (player, setting) ->
                                    set(
                                        player,
                                        setting,
                                        StringArgumentType.getString(context, VALUE))))))
        .build();
  }

  private void show(Player player, SettingDefinition setting) {
    var _ =
        settings
            .read(player, setting)
            .whenComplete((state, failure) -> {
              if (!player.isOnline()) {
                return;
              }
              if (failure != null) {
                player.sendMessage(
                    HouseStyle.error(
                        PlayerSettings.LABEL, Component.text(SettingsCopy.replyFailed())));
                return;
              }
              player.sendMessage(
                  switch (state) {
                    case SettingState.Available(var value) ->
                        HouseStyle.info(
                            PlayerSettings.LABEL,
                            Component.text(
                                SettingsCopy.replyShown(
                                    setting.label(),
                                    setting.display(value),
                                    setting.description())));
                    case SettingState.Unavailable(var reason) ->
                        HouseStyle.error(
                            PlayerSettings.LABEL,
                            Component.text(SettingsCopy.replyUnavailable(setting.label(), reason)));
                  });
            });
  }

  private void set(Player player, SettingDefinition setting, String input) {
    switch (setting.parse(input)) {
      case Result.Ok<SettingValue, String>(var value) ->
          settings.change(player, setting, Optional.of(value), () -> {});
      case Result.Err<SettingValue, String>(var problem) ->
          player.sendMessage(HouseStyle.error(PlayerSettings.LABEL, Component.text(problem)));
    }
  }

  private int withSetting(
      CommandContext<CommandSourceStack> context, BiConsumer<Player, SettingDefinition> action) {
    return asPlayer(
        context,
        player -> {
          var key = StringArgumentType.getString(context, KEY).toLowerCase(Locale.ROOT);
          settings
              .visible(player, key)
              .ifPresentOrElse(
                  setting -> action.accept(player, setting),
                  () ->
                      player.sendMessage(
                          HouseStyle.error(
                              PlayerSettings.LABEL,
                              Component.text(SettingsCopy.replyUnknown(key)))));
        });
  }

  static int asPlayer(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (com.shepherdjerred.thestorm.core.players.DelegatedCommand.active()) {
      return 0;
    }
    if (context.getSource().getSender() instanceof Player player) {
      action.accept(player);
    } else {
      context
          .getSource()
          .getSender()
          .sendMessage(
              HouseStyle.error(
                  PlayerSettings.LABEL, Component.text(SettingsCopy.replyPlayersOnly())));
    }
    return Command.SINGLE_SUCCESS;
  }

  private CompletableFuture<Suggestions> suggestKeys(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    if (context.getSource().getSender() instanceof Player player) {
      var typed = builder.getRemainingLowerCase();
      settings.visible(player).stream()
          .map(SettingDefinition::key)
          .filter(key -> key.startsWith(typed))
          .forEach(builder::suggest);
    }
    return builder.buildFuture();
  }

  private CompletableFuture<Suggestions> suggestValues(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    if (context.getSource().getSender() instanceof Player player) {
      var typed = builder.getRemainingLowerCase();
      settings
          .visible(player, StringArgumentType.getString(context, KEY).toLowerCase(Locale.ROOT))
          .ifPresent(setting ->
              settings.suggestions(player, setting).stream()
                  .filter(value -> value.startsWith(typed))
                  .forEach(builder::suggest));
    }
    return builder.buildFuture();
  }
}
