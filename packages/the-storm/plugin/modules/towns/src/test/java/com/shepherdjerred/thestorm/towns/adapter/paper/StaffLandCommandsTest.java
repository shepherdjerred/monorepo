package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.adapter.db.JooqTownsStore;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.time.InstantSource;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

final class StaffLandCommandsTest extends AegisServer {

  @Test
  void consoleReviewsAndSavesAnOfflineMayorsLandWithoutRestart() throws Exception {
    alice.disconnect();
    tick();
    var console = server.getConsoleSender();

    server.dispatchCommand(console, "town admin claim Aegis world 12 10 1");
    assertThat(plain(requireNonNull(console.nextComponentMessage())))
        .contains("Review claim of 8 chunk(s) for Aegis in world", "confirm-land");
    assertThat(storedClaims()).hasSize(2);

    server.dispatchCommand(console, "town admin confirm-land");
    tick();
    assertThat(plain(requireNonNull(console.nextComponentMessage())))
        .contains("Saved claim of 8 chunk(s) for Aegis.");
    assertThat(storedClaims()).hasSize(10);
    assertThat(breakAllowed(bob, block(192, Y, Z))).isFalse();

    server.dispatchCommand(console, "town admin unclaim Aegis world 13 10");
    assertThat(plain(requireNonNull(console.nextComponentMessage())))
        .contains("Review unclaim of 1 chunk(s) for Aegis");
    server.dispatchCommand(console, "town admin confirm-land");
    tick();
    assertThat(plain(requireNonNull(console.nextComponentMessage())))
        .contains("Saved unclaim of 1 chunk(s) for Aegis.");
    assertThat(storedClaims())
        .noneMatch(claim -> claim.chunk().equals(new ChunkPos("world", 13, 10)));
    assertThat(breakAllowed(bob, block(208, Y, Z))).isTrue();
  }

  @Test
  void staffCanClaimForAnOfflineCampButCannotConfirmAnotherActorsPreview() throws Exception {
    server.dispatchCommand(bob, "camp create");
    awaitLine(bob, "camp");
    bob.disconnect();
    tick();
    alice.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);

    server.dispatchCommand(alice, "town admin claim Bob world -30 -30");
    awaitLine(alice, "Review claim of 1 chunk(s) for Bob");
    var console = server.getConsoleSender();
    server.dispatchCommand(console, "town admin confirm-land");
    assertThat(plain(requireNonNull(console.nextComponentMessage())))
        .contains("No staff land change is waiting to be confirmed.");
    assertThat(storedClaims()).hasSize(2);

    server.dispatchCommand(alice, "town admin confirm-land");
    awaitLine(alice, "Saved claim of 1 chunk(s) for Bob.");
    assertThat(storedClaims())
        .anyMatch(claim -> claim.chunk().equals(new ChunkPos("world", -30, -30)));
    server.dispatchCommand(alice, "town admin unclaim Bob world -30 -30 override");
    awaitLine(alice, "Rule override requested");
    server.dispatchCommand(alice, "town admin confirm-land");
    awaitLine(alice, "Saved unclaim of 1 chunk(s) for Bob.");
    assertThat(storedClaims()).hasSize(2);
  }

  @Test
  void permissionIsRequiredForPreviewAndConfirmation() throws Exception {
    server.dispatchCommand(bob, "town admin claim Aegis world 12 10 override");
    server.dispatchCommand(bob, "town admin confirm-land");
    tick();
    assertThat(messages(bob)).noneMatch(message -> message.contains("Review claim"));
    assertThat(storedClaims()).hasSize(2);
  }

  private List<Claim> storedClaims() throws Exception {
    return new JooqTownsStore(plugin.database(), InstantSource.system())
        .loadAll()
        .get(10, TimeUnit.SECONDS)
        .claims();
  }
}
