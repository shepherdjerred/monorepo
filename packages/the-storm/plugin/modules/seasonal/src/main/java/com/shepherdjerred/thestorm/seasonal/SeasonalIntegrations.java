package com.shepherdjerred.thestorm.seasonal;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.skills.app.XpBoosts;
import java.util.ArrayList;
import java.util.List;

/** Seasonal registrations owned by the module's enable and disable lifecycle. */
final class SeasonalIntegrations {

  private record Boost(XpBoosts port, String name) {
    void unregister() {
      port.unregister(name);
    }
  }

  private final SeasonalCalendar calendar;
  private final ActiveSeasons active;
  private final List<Boost> boosts = new ArrayList<>();

  private SeasonalIntegrations(SeasonalCalendar calendar, ActiveSeasons active) {
    this.calendar = calendar;
    this.active = active;
  }

  static SeasonalIntegrations start(
      Services services, SeasonalConfig config, SeasonalCalendar calendar) {
    var registration = new SeasonalIntegrations(calendar, services.require(ActiveSeasons.class));
    registration.active.register(calendar);
    try {
      for (var event : config.events()) {
        for (var boost : event.activities(Activity.XpBoost.class)) {
          registration.add(services.require(XpBoosts.class), event.id(), boost);
        }
      }
    } catch (RuntimeException failed) {
      registration.stop();
      throw failed;
    }
    return registration;
  }

  private void add(XpBoosts port, String eventId, Activity.XpBoost boost) {
    var name = eventId + "-" + boost.id();
    port.register(
        name,
        boost.factor(),
        award -> {
          var day = calendar.today();
          return boost.appliesOn(day) && calendar.occurrence(eventId, day).isPresent();
        });
    boosts.add(new Boost(port, name));
  }

  void stop() {
    active.unregister(calendar);
    boosts.forEach(Boost::unregister);
    boosts.clear();
  }
}
