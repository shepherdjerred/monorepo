package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.text.NumberFormat;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;

/** Wording shared by the seasonal adapters. */
final class SeasonalText {

  private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("MMM d", Locale.ENGLISH);

  private SeasonalText() {}

  static String day(LocalDate date) {
    return DAY.format(date);
  }

  static String number(long value) {
    return NumberFormat.getIntegerInstance(Locale.ENGLISH).format(value);
  }

  /** A material or entity name as a player reads it: {@code PUMPKIN_PIE} becomes pumpkin pie. */
  static String named(String constant) {
    return constant.toLowerCase(Locale.ROOT).replace('_', ' ');
  }

  static String describe(
      Reward reward,
      java.util.Optional<com.shepherdjerred.thestorm.economy.app.CurrencyId> currency,
      java.util.Optional<com.shepherdjerred.thestorm.economy.app.MoneyFormatter> formatter) {
    return switch (reward) {
      case Reward.Item(var material, var amount) ->
          SeasonalCopy.rewardItem(amount, named(material));
      case Reward.Crystals(var amount) -> SeasonalCopy.rewardCrystals(number(amount));
      case Reward.Tokens(var amount) ->
          currency
              .flatMap(id ->
                  formatter.map(fmt ->
                      fmt.words(com.shepherdjerred.thestorm.economy.app.Money.of(id, amount))))
              .orElseGet(() ->
                  currency
                      .map(id -> number(amount) + " " + named(id.key()))
                      .orElseGet(() -> SeasonalCopy.rewardTokens(number(amount))));
      case Reward.Title(var id) -> SeasonalCopy.rewardTitle(named(id.replace('-', '_')));
      case Reward.SpellScroll(var spell, var amount) ->
          amount == 1
              ? SeasonalCopy.rewardScroll(amount, named(spell))
              : SeasonalCopy.rewardScrolls(amount, named(spell));
      case Reward.SpellBook(var spell) -> "a " + named(spell) + " spellbook";
      case Reward.Shards(var amount) ->
          amount == 1 ? SeasonalCopy.rewardShard(amount) : SeasonalCopy.rewardShards(amount);
    };
  }

  static String describe(
      List<Reward> rewards,
      java.util.Optional<com.shepherdjerred.thestorm.economy.app.CurrencyId> currency,
      java.util.Optional<com.shepherdjerred.thestorm.economy.app.MoneyFormatter> formatter) {
    return rewards.stream()
        .map(reward -> describe(reward, currency, formatter))
        .collect(Collectors.joining(", "));
  }

  /** Event copy written in MiniMessage. */
  static Component mini(String template) {
    return MiniCopy.render(template);
  }

  static void info(CommandSender to, String label, String line) {
    to.sendMessage(HouseStyle.info(label, Component.text(line)));
  }

  static void success(CommandSender to, String label, String line) {
    to.sendMessage(HouseStyle.success(label, Component.text(line)));
  }

  static void error(CommandSender to, String label, String line) {
    to.sendMessage(HouseStyle.error(label, Component.text(line)));
  }
}
