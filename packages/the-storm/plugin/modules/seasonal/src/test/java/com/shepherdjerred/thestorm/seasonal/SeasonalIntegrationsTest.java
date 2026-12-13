package com.shepherdjerred.thestorm.seasonal;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import com.shepherdjerred.thestorm.skills.app.XpBoostRegistry;
import com.shepherdjerred.thestorm.skills.app.XpBoosts;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

final class SeasonalIntegrationsTest {

  @Test
  void theSwitchAndLocalDateGateOtherModulesAndWeekendXp() {
    var config = SeasonalYaml.load(Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml"));
    var active = new ActiveSeasons();
    var boosts = new XpBoostRegistry();
    var services = new Services();
    services.provide(ActiveSeasons.class, active);
    services.provide(XpBoosts.class, boosts);
    var enabled = new AtomicBoolean();
    var now = new AtomicReference<>(Instant.parse("2027-01-16T18:00:00Z"));
    var calendar = new ConfiguredCalendar(config, now::get, enabled::get);
    active.reference("shops", java.util.Set.of("winter_vigil"));

    var integrations = SeasonalIntegrations.start(services, config, calendar);
    var award = new XpBoosts.Award(new UUID(0, 1), "fishing");

    assertThat(active.isActive("deep_freeze")).isFalse();
    assertThat(boosts.applying(award)).isEmpty();
    enabled.set(true);
    assertThat(active.isActive("deep_freeze")).isTrue();
    assertThat(boosts.applying(award)).containsEntry("deep_freeze-winter_training", 1.5);
    now.set(Instant.parse("2027-01-18T18:00:00Z"));
    assertThat(active.isActive("deep_freeze")).isTrue();
    assertThat(boosts.applying(award)).isEmpty();
    now.set(Instant.parse("2027-01-22T18:00:00Z"));
    assertThat(active.isActive("deep_freeze")).isFalse();

    integrations.stop();

    assertThat(active.calendarRegistered()).isFalse();
    assertThat(boosts.applying(award)).isEmpty();
  }
}
