package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mechanics.app.StargateAccess;
import com.shepherdjerred.thestorm.mechanics.app.StargateBook;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Direction;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Mount;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateFrame;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import java.util.IdentityHashMap;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.block.sign.Side;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.SignChangeEvent;

/** Binds a sign to an intact frame after its write is accepted by every other listener. */
final class StargateCreation implements Listener {
  private final ModuleContext context;
  private final StargateBook book;
  private final StargateAccess access;
  private final Protection protection;
  private final SealedWorlds sealed;
  private final StargateLimitText limitText;
  private final java.util.function.BooleanSupplier enabled;

  private record Pending(Stargate gate, StargateNetwork network, boolean newNetwork) {}

  private record NetworkChoice(StargateNetwork network, boolean created) {}

  private final IdentityHashMap<SignChangeEvent, Pending> pending = new IdentityHashMap<>();

  StargateCreation(
      ModuleContext context,
      StargateBook book,
      StargateAccess access,
      java.util.function.BooleanSupplier enabled) {
    this.context = context;
    this.book = book;
    this.access = access;
    this.enabled = enabled;
    this.limitText = new StargateLimitText(access.limits());
    this.protection = context.services().require(Protection.class);
    this.sealed = context.services().require(SealedWorlds.class);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void prepare(SignChangeEvent event) {
    if (event.getSide() != Side.FRONT || sealed.isSealed(event.getBlock().getWorld())) return;
    var lines = event.lines().stream().map(PaperGrid::plain).toList();
    var block = event.getBlock();
    var grid = new PaperGrid(block.getWorld());
    var view = PaperGrid.view(block, lines);
    if (view.mount() != Mount.WALL || view.facing().isEmpty()) return;
    var sign = PaperGrid.pos(block);
    if (book.committed()
        .flatMap(registry -> registry.sign(block.getWorld().getUID(), sign))
        .isPresent()) {
      reject(event, MechanicsCopy.stargateCreationRemoveExisting());
      return;
    }
    var facing = view.facing().orElseThrow();
    var frame = StargateFrame.find(grid, sign, facing);
    if (frame.isEmpty()) return;
    var option = lines.get(3).strip();
    if (!available(event, option)) return;
    var choice = networkChoice(event, lines.get(2));
    if (choice.isEmpty()) return;
    var network = choice.orElseThrow().network();
    if (!mayAdd(event, network, option)) return;
    if (!hasButton(grid, sign, facing, frame.orElseThrow())) {
      reject(event, MechanicsCopy.stargateCreationNeedButton());
      return;
    }
    var cells = new java.util.ArrayList<>(frame.orElseThrow().frameBlocks());
    cells.addAll(frame.orElseThrow().interior());
    cells.add(sign);
    cells.add(frame.orElseThrow().button(sign));
    var actor = event.getPlayer().getUniqueId();
    if (!mayBuild(actor, grid, sign, cells)) {
      reject(event, MechanicsCopy.stargateCreationNeedBuildPermission());
      return;
    }
    try {
      var id = new UUID(context.random().nextLong(), context.random().nextLong());
      var gate =
          new Stargate(
              id,
              network.id(),
              lines.getFirst(),
              actor,
              block.getWorld().getUID(),
              sign,
              frame.orElseThrow(),
              lines.get(1).isBlank() ? null : lines.get(1).strip(),
              option.equalsIgnoreCase("A"));
      if (lines.get(2).isBlank()) event.line(2, Component.text(network.name()));
      pending.put(event, new Pending(gate, network, choice.orElseThrow().created()));
    } catch (IllegalArgumentException error) {
      reject(event, MechanicsCopy.stargateCreationInvalidNames());
    }
  }

  private boolean available(SignChangeEvent event, String option) {
    if (!enabled.getAsBoolean()) {
      reject(event, MechanicsCopy.stargateUnavailable());
      return false;
    }
    if (!book.ready()) {
      reject(event, MechanicsCopy.stargateBusy());
      return false;
    }
    return validOption(event, option);
  }

  private boolean mayAdd(SignChangeEvent event, StargateNetwork network, String option) {
    var player = event.getPlayer();
    if (!access.mayCreate(player, network.access())) {
      reject(event, limitText.needsLevel());
      return false;
    }
    var level = access.level(player);
    var owned = book.gateCount(player.getUniqueId());
    if (owned >= access.limits().at(level)) {
      reject(event, limitText.refusal(level, owned));
      return false;
    }
    if (option.equalsIgnoreCase("A") && !book.canCreateAlwaysOpen(player.getUniqueId())) {
      reject(event, MechanicsCopy.stargateCreationAlwaysOpenLimit());
      return false;
    }
    return true;
  }

  private static boolean validOption(SignChangeEvent event, String option) {
    if (option.isEmpty() || option.equalsIgnoreCase("A")) return true;
    reject(event, MechanicsCopy.stargateCreationInvalidOption());
    return false;
  }

  private java.util.Optional<NetworkChoice> networkChoice(SignChangeEvent event, String line) {
    var name = line.isBlank() ? "central" : line.strip();
    var existing = book.registry().network(name);
    if (existing.isPresent())
      return java.util.Optional.of(new NetworkChoice(existing.orElseThrow(), false));
    try {
      var network =
          new StargateNetwork(
              new UUID(context.random().nextLong(), context.random().nextLong()),
              name,
              new NetworkAccess.Public());
      return java.util.Optional.of(new NetworkChoice(network, true));
    } catch (IllegalArgumentException error) {
      reject(event, MechanicsCopy.stargateCreationInvalidNetworkLine());
      return java.util.Optional.empty();
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void commit(SignChangeEvent event) {
    var creation = pending.remove(event);
    if (creation == null || event.isCancelled()) return;
    context.scheduler().runOnMainThread(() -> save(event, creation));
  }

  private void save(SignChangeEvent event, Pending creation) {
    var gate = creation.gate();
    var player = event.getPlayer();
    if (event.isCancelled() || !player.isOnline() || !book.ready() || !enabled.getAsBoolean())
      return;
    var network =
        creation.newNetwork()
            ? java.util.Optional.of(creation.network())
            : book.registry().network(gate.networkId());
    var grid = new PaperGrid(event.getBlock().getWorld());
    if (network.isEmpty()
        || !access.mayCreate(player, network.orElseThrow().access())
        || sealed.isSealed(grid.world())
        || !StargateIntegrity.valid(grid, gate, network.orElseThrow(), false)) {
      player.sendMessage(
          HouseStyle.error(
              MechanicsCopy.noticeLabel(),
              Component.text(MechanicsCopy.stargateCreationChangedBeforeSave())));
      return;
    }
    var cells = new java.util.ArrayList<>(gate.frame().frameBlocks());
    cells.addAll(gate.frame().interior());
    cells.add(gate.sign());
    cells.add(gate.button());
    if (!mayBuild(gate.ownerId(), grid, gate.sign(), cells)) {
      player.sendMessage(
          HouseStyle.error(
              MechanicsCopy.noticeLabel(),
              Component.text(MechanicsCopy.stargateCreationLostBuildPermission())));
      return;
    }
    var level = access.level(player);
    var limit = access.limits().at(level);
    var owned = book.gateCount(gate.ownerId());
    try {
      var _ =
          (creation.newNetwork()
                  ? book.createNetworkAndGate(creation.network(), gate, limit)
                  : book.createGate(gate, limit))
              .whenCompleteAsync(
                  (ignored, failure) -> {
                    if (failure != null) {
                      context.logger().error("Could not save Stargate {}", gate.name(), failure);
                      if (player.isOnline())
                        player.sendMessage(
                            HouseStyle.info(
                                MechanicsCopy.noticeLabel(),
                                Component.text(MechanicsCopy.stargateCreationSaveFailed())));
                    } else if (player.isOnline()) {
                      player.sendMessage(
                          HouseStyle.info(
                              MechanicsCopy.noticeLabel(),
                              Component.text(
                                  MechanicsCopy.stargateCreationCreated(
                                      gate.name(), owned + 1, limit))));
                      context
                          .services()
                          .require(
                              com.shepherdjerred.thestorm.mechanics.app.StargateMilestones.class)
                          .created(player.getUniqueId());
                    }
                  },
                  context.scheduler().mainThread());
    } catch (IllegalArgumentException | IllegalStateException failure) {
      player.sendMessage(
          HouseStyle.error(
              MechanicsCopy.noticeLabel(), Component.text(creationFailure(failure, level, owned))));
    }
  }

  private String creationFailure(RuntimeException failure, int level, int owned) {
    if (failure instanceof StargateBook.GateLimitException) return limitText.refusal(level, owned);
    if (failure instanceof StargateBook.AlwaysOpenLimitException)
      return MechanicsCopy.stargateCreationAlwaysOpenLimit();
    return MechanicsCopy.stargateCreationOverlapOrDuplicate();
  }

  private boolean mayBuild(UUID actor, PaperGrid grid, Pos sign, java.util.List<Pos> cells) {
    return cells.stream()
        .allMatch(pos ->
            protection.sameLand(grid.location(sign), grid.location(pos))
                && protection.check(actor, ProtectedAction.BUILD, grid.location(pos)).isAllowed());
  }

  private static boolean hasButton(
      PaperGrid grid, Pos sign, Direction facing, StargateFrame frame) {
    var button = frame.button(sign);
    if (!grid.contains(button) || !grid.loaded(button)) return false;
    return StargateIntegrity.button(grid, button, facing);
  }

  private static void reject(SignChangeEvent event, String reason) {
    event.setCancelled(true);
    event
        .getPlayer()
        .sendMessage(HouseStyle.error(MechanicsCopy.noticeLabel(), Component.text(reason)));
  }
}
