package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class SeasonalPresencePublisherTest {
  @Test
  void servesWinterVigilThroughJanuaryFirstOnlyWhileBothFlagsEnableIt() {
    var config = SeasonalYaml.load(Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml"));
    var time = new AtomicReference<>(Instant.parse("2027-01-02T07:59:59Z"));
    var logger = ComponentLogger.logger(SeasonalPresencePublisherTest.class);
    var sources = new LiveSwitch.Sources(time::get, Runnable::run, logger);
    var live = new LiveSwitch("Seasonal events", null, sources);
    var display = new LiveSwitch("Seasonal messages", null, sources);
    var changes = new ArrayList<Optional<SeasonalPresence.Lines>>();
    var port = new SeasonalPresence(changes::add);
    var publisher =
        new SeasonalPresencePublisher(
            port, new ConfiguredCalendar(config, time::get, live), display, config.events());
    publisher.start();
    assertThat(port.current()).isEmpty();

    display.set(true);
    assertThat(port.current()).isEmpty();

    live.set(true);
    publisher.refresh();
    var vigil = port.current().orElseThrow();
    var plain = PlainTextComponentSerializer.plainText();
    assertThat(plain.serialize(vigil.motd())).contains("The Winter Vigil is here!");
    assertThat(plain.serialize(vigil.tab())).contains("Winter Vigil");
    assertThat(plain.serialize(vigil.joinBanner())).contains("/seasonal");
    assertThat(changes).containsExactly(Optional.of(vigil));

    display.set(false);
    assertThat(port.current()).isEmpty();
    assertThat(changes).containsExactly(Optional.of(vigil), Optional.empty());

    display.set(true);
    time.set(Instant.parse("2027-01-02T08:00:00Z"));
    assertThat(port.current()).isEmpty();
    publisher.refresh();
    publisher.refresh();
    assertThat(changes)
        .containsExactly(
            Optional.of(vigil), Optional.empty(), Optional.of(vigil), Optional.empty());

    publisher.stop();
    assertThat(port.current()).isEmpty();
  }
}
