package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.geometry.WeatherForecast;
import org.bukkit.entity.Player;

/** Reports rain and thunder from the world's current weather clocks. */
record Barometer(Toolbox tools) implements Spell {

  @Override
  public SpellKind kind() {
    return SpellKind.BAROMETER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var world = caster.getWorld();
    var forecast =
        WeatherForecast.read(
            world.getClearWeatherDuration(),
            new WeatherForecast.Cycle(world.hasStorm(), world.getWeatherDuration()),
            new WeatherForecast.Cycle(world.isThundering(), world.getThunderDuration()));
    return Result.ok(() -> {
      tools
          .say()
          .info(
              caster, SpellsCopy.castForecast(change(forecast.rain()), change(forecast.thunder())));
      tools.fx().cast(kind(), Magic.at(caster));
    });
  }

  private static String change(WeatherForecast.Change change) {
    return switch (change.trend()) {
      case STARTS -> SpellsCopy.castForecastStarts(change.minutes());
      case CLEARS -> SpellsCopy.castForecastClears(change.minutes());
      case HELD_CLEAR -> SpellsCopy.castForecastHeldClear(change.minutes());
    };
  }
}
