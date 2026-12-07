package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.paper.Invulnerability;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.util.List;
import java.util.Locale;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Statistic;
import org.bukkit.WeatherType;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;

/** Player state, world weather/time and announcements. */
final class StaffAdministration {
  private final StaffCommands tools;

  StaffAdministration(StaffCommands tools) {
    this.tools = tools;
  }

  void register() {
    playerState();
    worldState();
    announcements();
    diagnostics();
  }

  private void playerState() {
    tools.add(
        "fly [player]",
        request -> {
          var player = target(request, 0);
          player.setAllowFlight(!player.getAllowFlight());
          if (!player.getAllowFlight()) player.setFlying(false);
          request.say(EssentialsCopy.adminPlayerFlight(player.getAllowFlight()));
        });
    tools.add(
        "god [player]",
        request -> {
          var player = target(request, 0);
          player.setInvulnerable(!Invulnerability.marked(player));
          request.say(EssentialsCopy.adminPlayerInvulnerable(Invulnerability.marked(player)));
        });
    tools.add(
        "heal [player]",
        request -> {
          var player = target(request, 0);
          var health = requireNonNull(player.getAttribute(Attribute.MAX_HEALTH));
          player.setHealth(health.getValue());
          player.setFireTicks(0);
          request.say(EssentialsCopy.adminPlayerHealed(player.getName()));
        });
    tools.add(
        "feed [player]",
        List.of("eat"),
        request -> {
          var player = target(request, 0);
          player.setFoodLevel(20);
          player.setSaturation(20);
          request.say(EssentialsCopy.adminPlayerFed(player.getName()));
        });
    tools.add(
        "speed <0..10> [player]",
        request -> {
          var speed = request.number(0, 0, 10) / 10f;
          var player = target(request, 1);
          if (player.isFlying()) player.setFlySpeed(speed);
          else player.setWalkSpeed(speed);
          request.say(EssentialsCopy.adminPlayerSpeedSet());
        });
    tools.add(
        "gamemode <survival|creative|adventure|spectator> [player]",
        List.of("gm"),
        request -> {
          var player = target(request, 1);
          player.setGameMode(parseGameMode(request.word(0)));
          request.say(EssentialsCopy.adminPlayerGamemodeSet());
        });
    tools.shortcut("gms", "gamemode", "survival", "gms [player]");
    tools.shortcut("gmc", "gamemode", "creative", "gmc [player]");
    tools.shortcut("gma", "gamemode", "adventure", "gma [player]");
    tools.shortcut("gmsp", "gamemode", "spectator", "gmsp [player]");
    tools.add(
        "rest [player]",
        request -> {
          var player = target(request, 0);
          player.setStatistic(Statistic.TIME_SINCE_REST, 0);
          request.say(EssentialsCopy.adminPlayerRestReset());
        });
  }

  private void worldState() {
    tools.add(
        "time <day|night|ticks>",
        request -> {
          var input = request.word(0);
          long ticks =
              switch (input) {
                case "day" -> 1000;
                case "night" -> 13000;
                default -> request.number(0, 0, 24000);
              };
          request.self().getWorld().setTime(ticks);
          request.say(EssentialsCopy.adminWorldTimeSet());
        });
    tools.shortcut("day", "time", "day", "day");
    tools.shortcut("night", "time", "night", "night");
    tools.add("weather <clear|rain> [seconds]", this::weather);
    tools.shortcut("sun", "weather", "clear", "sun [seconds]");
    tools.shortcut("rain", "weather", "rain", "rain [seconds]");
    tools.add(
        "thunder <on|off> [seconds]",
        request -> {
          var world = request.self().getWorld();
          var enabled = bool(request.word(0));
          world.setThundering(enabled);
          world.setThunderDuration(
              request.words().length > 1 ? request.number(1, 1, 3600) * 20 : 6000);
          request.say(EssentialsCopy.adminWorldThunder(enabled));
        });
    tools.add(
        "ptime <reset|ticks> [player]",
        request -> {
          var player = target(request, 1);
          if ("reset".equals(request.word(0))) player.resetPlayerTime();
          else player.setPlayerTime(request.number(0, 0, 24000), false);
          request.say(EssentialsCopy.adminWorldPersonalTimeSet());
        });
    tools.add(
        "pweather <reset|clear|rain> [player]",
        request -> {
          var player = target(request, 1);
          switch (request.word(0)) {
            case "reset" -> player.resetPlayerWeather();
            case "clear" -> player.setPlayerWeather(WeatherType.CLEAR);
            case "rain" -> player.setPlayerWeather(WeatherType.DOWNFALL);
            default ->
                throw new IllegalArgumentException(
                    EssentialsCopy.adminWorldPersonalWeatherInvalid());
          }
          request.say(EssentialsCopy.adminWorldPersonalWeatherSet());
        });
  }

  private void announcements() {
    tools.add(
        "broadcast <text>",
        List.of("bc"),
        request -> {
          request.word(0);
          var message = Component.text(EssentialsCopy.adminAnnouncement(request.input()));
          for (var player : tools.context.plugin().getServer().getOnlinePlayers())
            player.sendMessage(message);
        });
    tools.add(
        "broadcastworld <text>",
        request -> {
          request.word(0);
          var message = Component.text(EssentialsCopy.adminAnnouncement(request.input()));
          request.self().getWorld().getPlayers().forEach(player -> player.sendMessage(message));
        });
    tools.add(
        "kickall <reason>",
        request -> {
          request.word(0);
          for (var player : tools.context.plugin().getServer().getOnlinePlayers())
            if (!player.hasPermission("thestorm.essentials.kick.exempt"))
              player.kick(Component.text(request.input()));
        });
    tools.add("suicide", request -> request.self().setHealth(0));
  }

  private void diagnostics() {
    tools.add(
        "gc",
        List.of("lag", "mem", "memory"),
        request -> {
          var runtime = Runtime.getRuntime();
          request.say(
              EssentialsCopy.adminDiagGc(
                  (runtime.totalMemory() - runtime.freeMemory()) / 1048576,
                  runtime.maxMemory() / 1048576,
                  java.util.Arrays.toString(tools.context.plugin().getServer().getTPS())));
        });
    tools.add(
        "essentials status",
        request -> {
          if (!"status".equals(request.word(0)))
            throw new IllegalArgumentException(EssentialsCopy.adminDiagEssentialsUsage());
          request.say(EssentialsCopy.adminDiagEssentialsStatus(tools.state.ready()));
        });
  }

  static GameMode parseGameMode(String input) {
    return switch (input.toLowerCase(Locale.ROOT)) {
      case "0", "s", "survival" -> GameMode.SURVIVAL;
      case "1", "c", "creative" -> GameMode.CREATIVE;
      case "2", "a", "adventure" -> GameMode.ADVENTURE;
      case "3", "sp", "spectator" -> GameMode.SPECTATOR;
      default ->
          throw new IllegalArgumentException("Use survival, creative, adventure or spectator.");
    };
  }

  private Player target(StaffCommands.Request request, int index) {
    var player = request.target(index);
    request.others(player);
    return player;
  }

  private void weather(StaffCommands.Request request) {
    boolean storm =
        switch (request.word(0)) {
          case "clear" -> false;
          case "rain" -> true;
          default -> throw new IllegalArgumentException(EssentialsCopy.adminWorldWeatherInvalid());
        };
    var world = request.self().getWorld();
    world.setStorm(storm);
    world.setWeatherDuration(request.words().length > 1 ? request.number(1, 1, 3600) * 20 : 6000);
    request.say(EssentialsCopy.adminWorldWeatherSet());
  }

  private static boolean bool(String text) {
    return switch (text) {
      case "on" -> true;
      case "off" -> false;
      default -> throw new IllegalArgumentException(EssentialsCopy.adminWorldBoolInvalid());
    };
  }
}
