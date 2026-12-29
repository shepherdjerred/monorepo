package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.ShapedRecipe;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;

/** Alice's locked machines, redstone refusal notices, LockTrace logging, and denial metrics. */
final class RedstoneLockListenerTest extends AegisServer {

  private static final String STOPPED = "Redstone did not run your dispenser at world ";

  private Block machine(int x, Material type) {
    var block = block(x, Y, Z);
    block.setType(type);
    call(
        new BlockPlaceEvent(
            block,
            block.getState(),
            block.getRelative(BlockFace.DOWN),
            new ItemStack(type),
            alice,
            true,
            EquipmentSlot.HAND));
    tick();
    return block;
  }

  private boolean fires(Block machine) {
    return !call(new BlockDispenseEvent(machine, new ItemStack(Material.DIAMOND), new Vector()))
        .isCancelled();
  }

  private boolean crafts(Block crafter, String recipeKey) {
    var recipe =
        new ShapedRecipe(new NamespacedKey(plugin, recipeKey), new ItemStack(Material.DIAMOND));
    recipe.shape("D");
    recipe.setIngredient('D', Material.DIRT);
    return !call(new CrafterCraftEvent(crafter, recipe, new ItemStack(Material.DIAMOND)))
        .isCancelled();
  }

  private void dispenseOn(RedstoneLockListener listener, Block machine) {
    listener.onDispense(
        new BlockDispenseEvent(machine, new ItemStack(Material.DIAMOND), new Vector()));
  }

  private RedstoneLockListener registeredListener() {
    for (var registered : BlockDispenseEvent.getHandlerList().getRegisteredListeners()) {
      if (registered.getListener() instanceof RedstoneLockListener listener) {
        return listener;
      }
    }
    throw new IllegalStateException("redstone lock listener is not registered");
  }

  @Test
  void anOwnerIsToldOnceWhyRedstoneDidNotRunTheirMachines() {
    var first = machine(40, Material.DISPENSER);
    var second = machine(44, Material.DISPENSER);
    messages(alice);
    messages(bob);

    assertThat(fires(first)).isFalse();
    assertThat(messages(alice))
        .singleElement()
        .asString()
        .contains(STOPPED + "40 " + Y + " " + Z)
        .contains("look at the dispenser and use /lock redstone on");

    assertThat(fires(first)).isFalse();
    assertThat(fires(second)).isFalse();
    assertThat(messages(alice)).isEmpty();
    assertThat(messages(bob)).isEmpty();
  }

  @Test
  void wildernessRefusalCountsOncePerSiteInProtectionDenialsAndPrometheus() {
    var dispenser = machine(40, Material.DISPENSER);
    var crafter = machine(46, Material.CRAFTER);

    for (var attempt = 0; attempt < 5; attempt++) {
      assertThat(fires(dispenser)).isFalse();
      assertThat(crafts(crafter, "wild_craft_" + attempt)).isFalse();
    }

    assertThat(plugin.denials.totals())
        .containsExactly(
            Map.entry(new ProtectionDenials.Key(Act.USE_REDSTONE, Reason.LOCKED, Land.NONE), 2L));
    assertThat(counterValues(DenialCounts.REDSTONE_REFUSAL_METRIC))
        .containsEntry(List.of("wilderness", "dispenser"), 1L)
        .containsEntry(List.of("wilderness", "crafter"), 1L);
  }

  @Test
  void claimRefusalsRecordSpecificReasonsLandKindAndTraceLines() throws InterruptedException {
    var dispenser = machine(CLAIM_X + 3, Material.DISPENSER);
    var logged = new ArrayList<String>();
    var registered = registeredListener();
    var traced = new RedstoneLockListener(registered.locks(), registered.alerting(), logged::add);
    var spot = "world " + (CLAIM_X + 3) + " " + Y + " " + Z;

    // 1. PUBLIC_SWITCHES
    alice.teleport(new Location(world, CLAIM_X + 3, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim flag public-switches true")).isTrue();
    awaitLine(alice, "public-switches is now on here.");
    assertThat(fires(dispenser)).isFalse();
    assertThat(fires(dispenser)).isFalse();
    dispenseOn(traced, dispenser);
    dispenseOn(traced, dispenser);

    // 2. PUBLIC_BUILD
    assertThat(server.dispatchCommand(alice, "claim flag public-switches false")).isTrue();
    awaitLine(alice, "public-switches is now off here.");
    assertThat(server.dispatchCommand(alice, "claim flag public-build true")).isTrue();
    awaitLine(alice, "public-build is now on here.");
    assertThat(fires(dispenser)).isFalse();
    dispenseOn(traced, dispenser);

    // 3. CLAIM_ACCESS_WIDER (trusted outsider cannot open Alice's lock)
    assertThat(server.dispatchCommand(alice, "claim flag public-build false")).isTrue();
    awaitLine(alice, "public-build is now off here.");
    assertThat(server.dispatchCommand(alice, "claim trust Bob")).isTrue();
    awaitLine(alice, "Bob may now build");
    assertThat(fires(dispenser)).isFalse();
    dispenseOn(traced, dispenser);

    // 4. FOREIGN_POWER (lever in wilderness beside border machine)
    var border = machine(CLAIM_X, Material.DISPENSER);
    assertThat(server.dispatchCommand(alice, "claim untrust Bob")).isTrue();
    awaitLine(alice, "Bob is no longer trusted");
    assertThat(fires(dispenser)).isTrue();
    dispenseOn(traced, dispenser);
    block(WILD_X, Y, Z).setType(Material.LEVER);
    assertThat(fires(border)).isFalse();
    dispenseOn(traced, border);

    assertThat(plugin.denials.totals())
        .containsEntry(new ProtectionDenials.Key(Act.USE_REDSTONE, Reason.LOCKED, Land.TOWN), 4L);
    assertThat(counterValues(DenialCounts.REDSTONE_REFUSAL_METRIC))
        .containsEntry(List.of("public_switches", "dispenser"), 1L)
        .containsEntry(List.of("public_build", "dispenser"), 1L)
        .containsEntry(List.of("claim_access_wider", "dispenser"), 1L)
        .containsEntry(List.of("foreign_power", "dispenser"), 1L);
    var borderSpot = "world " + CLAIM_X + " " + Y + " " + Z;
    assertThat(logged)
        .containsExactly(
            "lock-redstone " + spot + " DISPENSER reason=public-switches",
            "lock-redstone " + spot + " DISPENSER reason=public-build",
            "lock-redstone " + spot + " DISPENSER reason=claim-access-wider",
            "lock-redstone " + borderSpot + " DISPENSER reason=foreign-power");
  }
}
