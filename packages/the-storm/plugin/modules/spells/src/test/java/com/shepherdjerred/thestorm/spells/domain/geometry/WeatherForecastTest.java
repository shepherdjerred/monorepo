package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class WeatherForecastTest {

  @Test
  void roundsTheRemainingServerTicksForRainAndThunderSeparately() {
    var forecast =
        WeatherForecast.read(
            0, new WeatherForecast.Cycle(true, 1_201), new WeatherForecast.Cycle(false, 1_200));

    assertThat(forecast.rain())
        .isEqualTo(new WeatherForecast.Change(WeatherForecast.Trend.CLEARS, 2));
    assertThat(forecast.thunder())
        .isEqualTo(new WeatherForecast.Change(WeatherForecast.Trend.STARTS, 1));
  }

  @Test
  void honorsTheClearWeatherOverride() {
    var forecast =
        WeatherForecast.read(
            2_401, new WeatherForecast.Cycle(false, 300), new WeatherForecast.Cycle(false, 600));

    assertThat(forecast.rain())
        .isEqualTo(new WeatherForecast.Change(WeatherForecast.Trend.HELD_CLEAR, 3));
    assertThat(forecast.thunder()).isEqualTo(forecast.rain());
  }
}
