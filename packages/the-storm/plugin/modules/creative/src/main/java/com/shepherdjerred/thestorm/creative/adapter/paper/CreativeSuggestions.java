package com.shepherdjerred.thestorm.creative.adapter.paper;

import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.creative.app.ClaimBook;
import com.shepherdjerred.thestorm.creative.domain.PlotFlag;
import com.shepherdjerred.thestorm.creative.domain.PlotSurface;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.function.Supplier;
import org.bukkit.entity.Player;

/** Tab-completion providers for {@link CreativePlots}. */
final class CreativeSuggestions {

  private CreativeSuggestions() {}

  static SuggestionProvider<CommandSourceStack> onlinePlayers() {
    return (context, builder) -> {
      var prefix = builder.getRemainingLowerCase();
      context.getSource().getSender().getServer().getOnlinePlayers().stream()
          .map(Player::getName)
          .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(prefix))
          .forEach(builder::suggest);
      return builder.buildFuture();
    };
  }

  static SuggestionProvider<CommandSourceStack> visiblePlots(ClaimBook book) {
    return matching(() -> book.visible().stream().map(view -> view.id().text()).toList());
  }

  static SuggestionProvider<CommandSourceStack> flags() {
    return matching(() -> Arrays.stream(PlotFlag.values()).map(PlotFlag::stored).toList());
  }

  static SuggestionProvider<CommandSourceStack> onOff() {
    return matching(() -> List.of("on", "off"));
  }

  static SuggestionProvider<CommandSourceStack> floors() {
    return matching(PlotSurface::floorNames);
  }

  static SuggestionProvider<CommandSourceStack> walls() {
    return matching(PlotSurface::wallNames);
  }

  static SuggestionProvider<CommandSourceStack> biomes() {
    return matching(PlotSurface::biomeNames);
  }

  static SuggestionProvider<CommandSourceStack> ratings() {
    return matching(() -> List.of("1", "2", "3", "4", "5"));
  }

  private static SuggestionProvider<CommandSourceStack> matching(
      Supplier<Collection<String>> options) {
    return (context, builder) -> {
      var prefix = builder.getRemainingLowerCase();
      options.get().stream()
          .filter(option -> option.toLowerCase(Locale.ROOT).startsWith(prefix))
          .forEach(builder::suggest);
      return builder.buildFuture();
    };
  }
}
