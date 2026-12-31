package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.adapter.db.JooqTownsStore;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.InstantSource;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** Staff give one town or camp more land or time, from the game or the console. */
final class StaffGrantCommandsTest extends AegisServer {

  @Test
  void theConsoleCanGiveAnOfflineOwnersTownMoreLandAndTakeItBack() throws Exception {
    alice.disconnect();
    tick();

    var usual = limitAfterBonus("aegis", 0);
    assertThat(limitAfterBonus("aegis", 7)).isEqualTo(usual + 7);
    assertThat(stored("Aegis").grants().bonusChunks()).isEqualTo(7);

    assertThat(limitAfterBonus("Aegis", 0)).isEqualTo(usual);
    assertThat(stored("Aegis").grants().bonusChunks()).isZero();
  }

  @Test
  void staffExtendACampAndSeeWhenItLapses() throws Exception {
    server.dispatchCommand(bob, "camp create");
    awaitLine(bob, "camp");
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    server.dispatchCommand(bob, "camp admin info Bob");
    awaitLine(bob, "Camp Bob: 1 members, 0/16 chunks.");
    var lapse = stored("Bob").lastActive().orElseThrow().plus(java.time.Duration.ofDays(37));
    server.dispatchCommand(bob, "camp admin extend Bob 30");
    awaitLine(bob, "The camp Bob will not lapse before");
    tick();

    assertThat(stored("Bob").grants().keptUntil().orElseThrow())
        .isBetween(lapse.minusSeconds(120), lapse.plusSeconds(120));
  }

  @Test
  void aTownCannotBeExtendedAndAnUnknownNameIsExplained() throws InterruptedException {
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    server.dispatchCommand(bob, "camp admin extend Aegis 5");
    awaitLine(bob, "Aegis");
    server.dispatchCommand(bob, "town admin bonus Nowhere 5");
    awaitLine(bob, "Nowhere");
  }

  @Test
  void aDelegatedStaffCommandCannotGrantLand() throws Exception {
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);
    com.shepherdjerred.thestorm.core.players.DelegatedCommand.run(
        () -> server.dispatchCommand(bob, "town admin bonus Aegis 50"));
    tick();
    assertThat(stored("Aegis").grants().bonusChunks()).isZero();
  }

  @Test
  void playersCannotUseThem() throws Exception {
    server.dispatchCommand(bob, "town admin bonus Aegis 50");
    server.dispatchCommand(bob, "camp admin info Aegis");
    tick();

    assertThat(stored("Aegis").grants().bonusChunks()).isZero();
  }

  /** Sets a bonus from the console and reads the new limit from its reply. */
  private int limitAfterBonus(String town, int chunks) {
    var console = server.getConsoleSender();
    server.dispatchCommand(console, "town admin bonus " + town + " " + chunks);
    tick();
    var reply = plain(requireNonNull(console.nextComponentMessage()));
    var limit = java.util.regex.Pattern.compile("may hold (\\d+) in total").matcher(reply);
    assertThat(limit.find()).as(reply).isTrue();
    return Integer.parseInt(limit.group(1));
  }

  /** The town or camp as a restarted server would read it. */
  private Town stored(String name) throws Exception {
    return new JooqTownsStore(plugin.database(), InstantSource.system())
        .loadAll().get(10, TimeUnit.SECONDS).towns().stream()
            .filter(town -> town.name().equals(name))
            .findFirst()
            .orElseThrow();
  }
}
