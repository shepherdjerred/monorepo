package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockType;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.minecart.HopperMinecart;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.plugin.RegisteredListener;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class VisitorViewTest extends AegisServer {
  private LockListener listener;
  private VisitorView view;
  private TownsState state;
  private Claim claim;

  @BeforeEach
  void viewer() {
    listener =
        Arrays.stream(PlayerInteractEvent.getHandlerList().getRegisteredListeners())
            .map(RegisteredListener::getListener)
            .filter(LockListener.class::isInstance)
            .map(LockListener.class::cast)
            .findFirst()
            .orElseThrow();
    state = new TownsState(new RegionIndex(List.of()));
    var town = Town.found(UUID.randomUUID(), "Birch", Instant.EPOCH, alice.getUniqueId());
    state.addTown(town);
    claim =
        new Claim(TownCommands.chunkOf(alice), town.id(), ClaimFlags.of(ClaimFlag.PUBLIC_ENTITIES));
    state.addClaim(claim);
    view =
        new VisitorView(
            state,
            listener.locks(),
            new LockAccess(state),
            new VisitorView.Markers(
                new Drops(new NamespacedKey(plugin, "death_drop")),
                new GuestBuilds(new NamespacedKey(plugin, "guest_placed"))));
  }

  @Test
  void aNamedGuestCanRecoverOnlyTheMarkedBlock() {
    state.attachFriends((a, b) -> a.equals(alice.getUniqueId()) && b.equals(bob.getUniqueId()));
    var helper = Optional.of(new PlayerRef(bob.getUniqueId(), "Bob"));
    var support = block(180, Y, Z);
    support.setType(Material.STONE);
    assertThat(view.block(alice, helper, support)).contains("Break no");
    assertThat(view.markers().placements().record(support, bob.getUniqueId())).isTrue();
    assertThat(view.block(alice, helper, support)).contains("Break yes");
    support.setType(Material.GOLD_BLOCK);
    assertThat(view.block(alice, helper, support)).contains("Break no");
  }

  @Test
  void lookingAtAContainerUsesItsActualLockWithoutChangingIt() {
    var block = block(180, Y, Z);
    block.setType(Material.BARREL);
    var id = LockGuard.position(block);
    var donation =
        Lock.of(
            UUID.randomUUID(),
            alice.getUniqueId(),
            Set.of(id),
            Lock.Options.NONE.withType(LockType.DONATION, ""));
    var book = listener.service().book();
    book.put(donation);
    assertThat(view.block(alice, Optional.empty(), block))
        .contains("Open yes", "Add items yes", "Take items no", "Break no");
    assertThat(view.block(alice, Optional.of(new PlayerRef(alice.getUniqueId(), "Alice")), block))
        .contains("Take items yes", "Break yes");
    assertThat(view.block(bob, Optional.empty(), block)).contains("your town’s land");
    assertThat(book.lockAt(id)).contains(donation);
  }

  @Test
  void aLockedDisplayStillDeniesAnotherTownMemberAndStorageUsesItsOwnRule() {
    var spot = block(180, Y, Z);
    var display = world.spawn(spot.getLocation(), ArmorStand.class);
    listener
        .service()
        .book()
        .put(
            Lock.of(
                UUID.randomUUID(),
                bob.getUniqueId(),
                Set.of(LockGuard.position(spot)),
                Lock.Options.NONE));
    var mayor = Optional.of(new PlayerRef(alice.getUniqueId(), "Alice"));
    assertThat(view.entity(alice, mayor, display)).isEqualTo("Handle display no · Break no");
    var cart = world.spawn(block(182, Y, Z).getLocation(), HopperMinecart.class);
    assertThat(view.entity(alice, Optional.empty(), cart)).contains("Ride yes", "Take items no");
    state.replaceClaim(claim.withFlag(ClaimFlag.PUBLIC_BUILD, true));
    assertThat(view.entity(alice, Optional.empty(), cart)).contains("Ride yes", "Take items yes");
  }
}
