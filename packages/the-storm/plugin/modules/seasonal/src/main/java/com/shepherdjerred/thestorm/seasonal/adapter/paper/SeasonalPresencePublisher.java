package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.stream.Collectors;

/** Adapts validated event content to the messages module's in-game presentation. */
final class SeasonalPresencePublisher {

  private final SeasonalPresence port;
  private final SeasonalCalendar calendar;
  private final LiveSwitch display;
  private final Map<String, SeasonalPresence.Lines> copy;

  SeasonalPresencePublisher(
      SeasonalPresence port,
      SeasonalCalendar calendar,
      LiveSwitch display,
      List<SeasonEvent> events) {
    this.port = port;
    this.calendar = calendar;
    this.display = display;
    this.copy =
        events.stream()
            .collect(
                Collectors.toUnmodifiableMap(SeasonEvent::id, SeasonalPresencePublisher::render));
  }

  void start() {
    display.onChange(ignored -> port.refresh());
    port.install(this::current);
    display.refresh();
  }

  void refresh() {
    display.refresh();
    port.refresh();
  }

  void stop() {
    port.clear();
  }

  private Optional<SeasonalPresence.Lines> current() {
    if (!display.live()) return Optional.empty();
    return calendar.active(calendar.today()).stream()
        .findFirst()
        .map(active ->
            Objects.requireNonNull(
                copy.get(active.event().id()),
                () -> "No presence copy for " + active.event().id()));
  }

  private static SeasonalPresence.Lines render(SeasonEvent event) {
    var content = event.copy();
    return new SeasonalPresence.Lines(
        SeasonalText.mini(content.motd()),
        SeasonalText.mini(content.tab()),
        HouseStyle.info(event.title(), SeasonalText.mini(content.joinBanner())));
  }
}
