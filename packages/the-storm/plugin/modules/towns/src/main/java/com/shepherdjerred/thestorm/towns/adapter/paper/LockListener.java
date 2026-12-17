package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAttempt;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import com.shepherdjerred.thestorm.towns.domain.lock.LockProblem;
import com.shepherdjerred.thestorm.towns.domain.lock.LockType;
import com.shepherdjerred.thestorm.towns.domain.lock.TransferAlerts;
import com.shepherdjerred.thestorm.towns.domain.town.TownRules;
import io.papermc.paper.event.entity.ItemTransportingEntityValidateTargetEvent;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.time.Duration;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Server;
import org.bukkit.block.Block;
import org.bukkit.block.data.Openable;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Vehicle;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityPlaceEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Locked containers, on any land: only their owner, the players they trust and (by config) their
 * town mates open or break them; items move between one owner's locks and the blocks that owner
 * placed; explosions, pistons, fire and mobs never destroy them; nobody else places a container,
 * hopper or redstone where it would reach into them. A lock follows its blocks: breaking one
 * releases it, and a double chest its owner completes is locked whole.
 */
final class LockListener implements Listener {

  /** How far (Manhattan) a redstone component can reach a dispenser, dropper or crafter. */
  private static final int WIRE_REACH = 2;

  private final LockGuard locks;
  private final LockService service;
  private final BlockKinds kinds;
  private final Placers placers;
  private final RandomGenerator random;
  private final Scheduler scheduler;
  private final Wallets wallets;
  private final ComponentLogger logger;
  private final LockTrace trace = new LockTrace();
  private final TransferAlerts alerts = new TransferAlerts(TransferAlerts.COOLDOWN_MILLIS);
  private final Server server;
  private final InstantSource time;
  private final Map<BlockPos, UUID> pendingAutoLocks = new HashMap<>();

  record PlacementTools(
      Placers placers,
      RandomGenerator random,
      Scheduler scheduler,
      Wallets wallets,
      ComponentLogger logger) {}

  /** Who can be told that a lock rule stopped their machine, and the clock that throttles it. */
  record Alerting(Server server, InstantSource time) {}

  LockListener(LockGuard locks, LockService service, PlacementTools tools, Alerting alerting) {
    this.locks = locks;
    this.server = alerting.server();
    this.time = alerting.time();
    this.service = service;
    this.kinds = locks.kinds();
    this.wallets = tools.wallets();
    this.placers = tools.placers();
    this.random = tools.random();
    this.scheduler = tools.scheduler();
    this.logger = tools.logger();
  }

  LockGuard locks() {
    return locks;
  }

  LockService service() {
    return service;
  }

  BlockKinds kinds() {
    return kinds;
  }

  @EventHandler(priority = EventPriority.NORMAL)
  void onInteract(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block == null
        || event.useInteractedBlock() == Event.Result.DENY
        || event.getAction() != Action.RIGHT_CLICK_BLOCK
        || !kinds.isLockable(block.getType())) {
      return;
    }
    var blocks = new ArrayList<>(LockGuard.covered(block));
    blocks.addAll(Chests.shelfChain(block));
    if (!locks.mayOpen(event.getPlayer(), blocks)) {
      var lock = locks.lockOf(block);
      if (lock != null
          && lock.options().type() == LockType.PASSWORD
          && !locks.knowsPassword(event.getPlayer().getUniqueId(), lock)) {
        locks.expectPassword(event.getPlayer().getUniqueId(), lock);
        event
            .getPlayer()
            .sendMessage(
                Notices.info(
                    Notices.LOCKS,
                    "Type this lock's password in chat. It lasts until you log out."));
      }
      event.setUseInteractedBlock(Event.Result.DENY);
      event.setUseItemInHand(Event.Result.DENY);
      return;
    }
    var opened = locks.lockOf(block);
    if (opened != null) {
      service.touch(opened);
    }
    openAndClose(block);
  }

  /** True when placing a block or entity of {@code kind} locks it for {@code player}. */
  boolean willLock(Player player, LockModes.Kind kind) {
    return service.policy().autoLockOnPlace()
        && service.modes().get(player.getUniqueId()).autoLocks(kind);
  }

  /**
   * Iron doors, trapdoors and gates do not open on a click, so a player who may use the lock opens
   * them. They close after the configured delay, as does any door whose autoclose flag is on.
   */
  private void openAndClose(Block block) {
    if (!(block.getBlockData() instanceof Openable)) {
      return;
    }
    var lock = locks.lockOf(block);
    if (lock == null) {
      lock = Doors.otherHalf(block).map(locks::lockOf).orElse(null);
    }
    if (lock == null) {
      return;
    }
    var iron = block.getType().name().startsWith("IRON_");
    if (iron) {
      for (var part : LockGuard.container(block)) {
        if (part.getBlockData() instanceof Openable openable && !openable.isOpen()) {
          openable.setOpen(true);
          part.setBlockData(openable);
        }
      }
    }
    if (iron || lock.options().flags().autoclose()) {
      var _ =
          scheduler.runOnMainThreadLater(
              Duration.ofSeconds(service.policy().autocloseSeconds()), () -> close(block));
    }
  }

  private static void close(Block block) {
    for (var part : LockGuard.container(block)) {
      if (part.getBlockData() instanceof Openable openable && openable.isOpen()) {
        openable.setOpen(false);
        part.setBlockData(openable);
      }
    }
  }

  @EventHandler(priority = EventPriority.LOW)
  void onChat(AsyncChatEvent event) {
    var playerId = event.getPlayer().getUniqueId();
    if (!locks.isAwaitingPassword(playerId)) {
      return;
    }
    event.setCancelled(true);
    var word = PlainTextComponentSerializer.plainText().serialize(event.message());
    var player = event.getPlayer();
    scheduler.runOnMainThread(() -> submitPassword(player, word));
  }

  /** Checks {@code word} against the password {@code player} was just asked for. */
  void submitPassword(Player player, String word) {
    var lockId = locks.takePasswordPrompt(player.getUniqueId());
    if (lockId == null) {
      return;
    }
    var lock = service.book().all().stream().filter(found -> found.id().equals(lockId)).findFirst();
    if (lock.isEmpty()) {
      player.sendMessage(Notices.error(Notices.LOCKS, "That lock is gone."));
      return;
    }
    if (!lock.get().options().password().equals(word)) {
      player.sendMessage(Notices.error(Notices.LOCKS, "That password is wrong."));
      return;
    }
    locks.grantPassword(player.getUniqueId(), lockId);
    player.sendMessage(Notices.success(Notices.LOCKS, "Password accepted until you log out."));
  }

  @EventHandler(priority = EventPriority.LOW)
  void onQuit(PlayerQuitEvent event) {
    locks.forgetPasswords(event.getPlayer().getUniqueId());
    alerts.forget(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onClick(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) {
      return;
    }
    var restriction = restriction(player, event.getView().getTopInventory());
    if (restriction == LockAccess.Movement.FULL) {
      return;
    }
    var takes = takesFrom(event);
    var puts = putsInto(event);
    var refused =
        switch (restriction) {
          case NONE, LOOK -> takes || puts;
          case PUT -> takes;
          case TAKE -> puts;
          case FULL -> false;
        };
    if (refused) {
      event.setCancelled(true);
      player.sendMessage(Notices.error(Notices.LOCKS, refusal(restriction)));
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDrag(InventoryDragEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) {
      return;
    }
    var top = event.getView().getTopInventory();
    var restriction = restriction(player, top);
    if (restriction == LockAccess.Movement.FULL) {
      return;
    }
    var touchesTop = event.getRawSlots().stream().anyMatch(slot -> slot < top.getSize());
    if (touchesTop && restriction != LockAccess.Movement.PUT) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    if (!locks.mayBreak(event.getPlayer(), List.of(event.getBlock()))) {
      event.setCancelled(true);
    }
  }

  /** The block is gone, so whatever lock covered it no longer does. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBroken(BlockBreakEvent event) {
    pendingAutoLocks.remove(LockGuard.position(event.getBlock()));
    placers.forget(event.getBlock());
    if (locks.lockOf(event.getBlock()) != null) {
      service.release(LockGuard.position(event.getBlock()));
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    if (event instanceof BlockMultiPlaceEvent
        && !kinds.registersOnPlace(event.getBlock().getType())) {
      return;
    }
    var block = event.getBlock();
    if (locks.isSealed(block.getWorld())) {
      return;
    }
    var player = event.getPlayer();
    var type = block.getType();
    if (kinds.isRedstone(type) && !mayWireNear(player, block)) {
      event.setCancelled(true);
      return;
    }
    if (!kinds.registersOnPlace(type)) {
      return;
    }
    if (!willLock(player, kinds.lockKind(type))) {
      return;
    }
    if (service.isSettling()) {
      player.sendMessage(
          Notices.error(
              Notices.LOCKS, "Locks are saving; try placing the container again shortly."));
      event.setCancelled(true);
      return;
    }
    if (!mayPlaceBeside(player, block)) {
      event.setCancelled(true);
      return;
    }
    var partner = Chests.partner(block);
    if (partner.isPresent()
        && locks.lockOf(partner.get()) == null
        && !player.getUniqueId().equals(placers.placedBy(partner.get()))) {
      player.sendMessage(
          Notices.error(
              Notices.LOCKS, "That chest belongs to someone else; place yours separately."));
      event.setCancelled(true);
      return;
    }
  }

  /**
   * A container placed where a lock was left behind clears it; a placed lockable remembers who
   * placed it; and a chest completing its owner's locked chest is locked with it.
   */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlaced(BlockPlaceEvent event) {
    if (event instanceof BlockMultiPlaceEvent
        && !kinds.registersOnPlace(event.getBlock().getType())) {
      return;
    }
    var block = event.getBlock();
    if (locks.isSealed(block.getWorld())) {
      return;
    }
    var position = LockGuard.position(block);
    var already = service.book().lockAt(position).orElse(null);
    if (already != null) {
      var partner = Doors.otherHalf(block).map(LockGuard::position).orElse(null);
      if (partner != null && already.blocks().contains(partner)) {
        return;
      }
      service.release(position);
    }
    if (!kinds.isLockable(block.getType())) {
      return;
    }
    if (!placers.record(block, event.getPlayer().getUniqueId())) {
      returnContainer(event.getPlayer(), block, position, "tile-update-failed");
      return;
    }
    if (extendJoinedChest(event.getPlayer(), block, position)) {
      return;
    }
    if (extendDoorHalf(event.getPlayer(), block, position)) {
      return;
    }
    if (!kinds.registersOnPlace(block.getType())
        || !willLock(event.getPlayer(), kinds.lockKind(block.getType()))) {
      return;
    }
    autoLockPlaced(event.getPlayer(), block, position);
  }

  /**
   * A hopper or chest minecart (or a chest boat) a player puts down remembers them, so it carries
   * items to and from their own locks as a hopper they placed would.
   */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onEntityPlaced(EntityPlaceEvent event) {
    var player = event.getPlayer();
    var entity = event.getEntity();
    if (player == null
        || !(entity instanceof Vehicle)
        || !(entity instanceof InventoryHolder)
        || locks.isSealed(entity.getWorld())) {
      return;
    }
    placers.record(entity, player.getUniqueId());
  }

  private boolean extendJoinedChest(Player player, Block block, BlockPos position) {
    var partner = Chests.partner(block);
    if (partner.isEmpty()) {
      return false;
    }
    var lock = locks.lockOf(partner.get());
    if (lock == null || !locks.mayBreak(player, lock, partner.get())) {
      return false;
    }
    var extended = service.extendOnPlacement(lock, position);
    if (extended.isEmpty()) {
      revokeUnstoredPlacement(player, block, position, "extend-failed");
      return true;
    }
    var _ =
        extended
            .get()
            .saved()
            .whenComplete((saved, failure) -> {
              if (failure != null) {
                revokeUnstoredPlacement(player, block, position, "save-failed");
              }
            });
    return true;
  }

  /** The other half of this door is already locked, so this half joins that lock. */
  private boolean extendDoorHalf(Player player, Block block, BlockPos position) {
    var partner = Doors.otherHalf(block).orElse(null);
    if (partner == null) {
      return false;
    }
    var lock = locks.lockOf(partner);
    if (lock == null
        || lock.blocks().contains(position)
        || !locks.mayBreak(player, lock, partner)) {
      return lock != null;
    }
    var extended = service.extendOnPlacement(lock, position);
    if (extended.isEmpty()) {
      revokeUnstoredPlacement(player, block, position, "extend-failed");
      return true;
    }
    var _ =
        extended
            .get()
            .saved()
            .whenComplete((saved, failure) -> {
              if (failure != null) {
                revokeUnstoredPlacement(player, block, position, "save-failed");
              }
            });
    return true;
  }

  void autoLockPlaced(Player player, Block block, BlockPos position) {
    var blocks = LockGuard.container(block).stream().map(LockGuard::position).toList();
    var standing =
        new LockAttempt.Standing(player.getUniqueId(), true, locks.ground(player, block), false);
    var token = TownRules.newId(random);
    pendingAutoLocks.put(position, token);
    var result = service.lock(player.getUniqueId(), blocks, standing);
    switch (result) {
      case Result.Ok<Change<Lock>, List<LockProblem>>(var change) -> {
        var _ =
            change
                .saved()
                .whenComplete((saved, failure) -> {
                  if (!pendingAutoLocks.remove(position, token)) {
                    return;
                  }
                  if (failure != null) {
                    revokeUnstoredPlacement(player, block, position, "save-failed");
                    return;
                  }
                  LockFee.charge(
                      new LockFee.Bill(wallets, scheduler, service, player), change.value());
                  tellPlacementTip(player, change.value());
                });
      }
      case Result.Err<Change<Lock>, List<LockProblem>>(var problems) -> {
        pendingAutoLocks.remove(position, token);
        if (onlyLimitReached(problems)) {
          // Past the limit the block stays, unlocked; its placer is recorded so they can lock it
          // once they free a lock.
          player.sendMessage(
              Notices.info(Notices.LOCKS, limitNotice(service.policy().maxPerPlayer())));
          return;
        }
        revokeUnstoredPlacement(player, block, position, problemNames(problems));
      }
    }
  }

  /** The first time a placement locks, says what it did and where to change it. */
  private void tellPlacementTip(Player player, Lock lock) {
    if (service.modes().get(player.getUniqueId()).placementTipShown()) {
      return;
    }
    player.sendMessage(PlacementTip.message(lock.options()));
    service.markPlacementTipShown(player.getUniqueId());
  }

  private static String problemNames(List<LockProblem> problems) {
    return problems.stream()
        .map(problem -> problem.getClass().getSimpleName())
        .collect(joining(","));
  }

  private static boolean onlyLimitReached(List<LockProblem> problems) {
    return !problems.isEmpty()
        && problems.stream().allMatch(LockProblem.LimitReached.class::isInstance);
  }

  /** Told when a placed block stays unlocked because its placer holds the most locks allowed. */
  private static String limitNotice(int limit) {
    return "You hold "
        + limit
        + " locks, the most allowed, so this was placed unlocked. /unlock an old lock, then /lock"
        + " this one to protect it.";
  }

  /**
   * A container that could not be locked is broken and given back, so it never stands unlocked
   * where its placer expects a lock. A door, trapdoor or fence gate holds nothing to protect, so it
   * stays where it was placed, unlocked, and its placer is told to lock it by hand.
   */
  private void revokeUnstoredPlacement(
      Player player, Block block, BlockPos position, String reason) {
    if (kinds.lockKind(block.getType()) == LockModes.Kind.DOOR) {
      logger.info(LockTrace.kept(placed(player, block), reason));
      player.sendMessage(
          Notices.error(
              Notices.LOCKS,
              "That could not be locked, so it stays unlocked; use /lock on it to protect it."));
      return;
    }
    if (kinds.isLockable(block.getType()) && player.getUniqueId().equals(placers.placedBy(block))) {
      returnContainer(player, block, position, reason);
      return;
    }
    player.sendMessage(
        Notices.error(
            Notices.LOCKS, "The container could not be locked and was returned; try again."));
  }

  /** Breaks {@code block}, gives it back, and records why. */
  private void returnContainer(Player player, Block block, BlockPos position, String reason) {
    logger.info(LockTrace.returned(placed(player, block), reason));
    placers.forget(block);
    block.breakNaturally();
    service.release(position);
    player.sendMessage(Notices.error(Notices.LOCKS, returnMessage(reason)));
  }

  private static String placed(Player player, Block block) {
    return player.getName()
        + " "
        + block.getWorld().getName()
        + " "
        + block.getX()
        + " "
        + block.getY()
        + " "
        + block.getZ()
        + " "
        + block.getType().name();
  }

  private static String returnMessage(String reason) {
    if (reason.equals("tile-update-failed")) {
      return "The container could not remember its owner and was returned; try again.";
    }
    return "The container could not be locked and was returned; try again.";
  }

  /** No container or hopper beside someone else's locked container, where it could reach in. */
  private boolean mayPlaceBeside(Player player, Block block) {
    for (var face : Redstone.FACES) {
      if (!locks.mayBreak(player, List.of(block.getRelative(face)))) {
        return false;
      }
    }
    return true;
  }

  /** No redstone within reach of someone else's locked dispenser, dropper or crafter. */
  private boolean mayWireNear(Player player, Block block) {
    for (var dx = -WIRE_REACH; dx <= WIRE_REACH; dx++) {
      for (var dy = -WIRE_REACH; dy <= WIRE_REACH; dy++) {
        for (var dz = -WIRE_REACH; dz <= WIRE_REACH; dz++) {
          if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= WIRE_REACH
              && !mayWire(player, block.getRelative(dx, dy, dz))) {
            return false;
          }
        }
      }
    }
    return true;
  }

  private boolean mayWire(Player player, Block near) {
    if (!kinds.isRedstoneDriven(near.getType())) {
      return true;
    }
    return locks.mayWire(player, List.of(near));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onItemMove(InventoryMoveItemEvent event) {
    var source = event.getSource();
    var destination = event.getDestination();
    var site = spot(source) + " -> " + spot(destination);
    var refusal = locks.transferRefusal(source, destination);
    if (refusal.isEmpty()) {
      trace.allowed(site);
      return;
    }
    event.setCancelled(true);
    locks.counts().lockMoveRefused(site, refusal.orElseThrow());
    var reason = LockTrace.reason(refusal.orElseThrow());
    var line =
        LockTrace.move(
            spot(source) + " " + material(source),
            spot(destination) + " " + material(destination),
            reason);
    trace.moveOnce(site, line, reason).ifPresent(logger::info);
    tellStopped(source, destination, site, refusal.orElseThrow());
  }

  /**
   * Tells each online player the refused move concerns (the owners of its locks, the placers of its
   * other ends) why their machine stopped, once per site in {@link TransferAlerts#COOLDOWN_MILLIS}.
   */
  private void tellStopped(
      Inventory source, Inventory destination, String site, LockAccess.TransferRefusal refusal) {
    var parties = locks.transferParties(source, destination);
    if (parties.isEmpty()) {
      return;
    }
    var now = time.millis();
    var message =
        Notices.error(
            Notices.LOCKS,
            LockTrace.stopped(
                name(source) + " at " + spot(source),
                name(destination) + " at " + spot(destination),
                refusal));
    for (var party : parties) {
      var player = server.getPlayer(party);
      if (player != null && player.isOnline() && alerts.shouldTell(party, site, now)) {
        player.sendMessage(message);
      }
    }
  }

  /** What holds {@code inventory}, as a player reads it: {@code hopper minecart}, {@code chest}. */
  private static String name(Inventory inventory) {
    return material(inventory).toLowerCase(Locale.ROOT).replace('_', ' ');
  }

  private static String spot(Inventory inventory) {
    var at = inventory.getLocation();
    if (at == null || at.getWorld() == null) {
      return "unknown";
    }
    return at.getWorld().getName()
        + " "
        + at.getBlockX()
        + " "
        + at.getBlockY()
        + " "
        + at.getBlockZ();
  }

  private static String material(Inventory inventory) {
    if (inventory.getHolder(false) instanceof Entity holder) {
      return holder.getType().name();
    }
    var at = inventory.getLocation();
    if (at == null || at.getWorld() == null) {
      return "unknown";
    }
    return at.getBlock().getType().name();
  }

  /** Pre-existing wiring and piston-moved power sources cannot bypass a machine's lock option. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDispense(BlockDispenseEvent event) {
    if (!locks.mayAutomate(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCrafterCraft(CrafterCraftEvent event) {
    if (!locks.mayAutomate(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  /** Copper golems carry items for nobody's lock, so they never take from or fill a locked one. */
  @EventHandler(priority = EventPriority.LOW)
  void onGolemTarget(ItemTransportingEntityValidateTargetEvent event) {
    for (var block : LockGuard.container(event.getBlock())) {
      var lock = locks.lockOf(block);
      if (lock != null && !lock.options().flags().golem()) {
        event.setAllowed(false);
        return;
      }
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onEntityExplode(EntityExplodeEvent event) {
    event.blockList().removeIf(this::resistsExplosion);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBlockExplode(BlockExplodeEvent event) {
    event.blockList().removeIf(this::resistsExplosion);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPistonExtend(BlockPistonExtendEvent event) {
    // The list holds the blocks the piston would destroy (a shulker box) as well as move.
    if (touchesLock(event.getBlocks())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPistonRetract(BlockPistonRetractEvent event) {
    if (touchesLock(event.getBlocks())) {
      event.setCancelled(true);
    }
  }

  private boolean touchesLock(List<Block> blocks) {
    return blocks.stream().anyMatch(block -> locks.lockOf(block) != null);
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onBurn(BlockBurnEvent event) {
    if (locks.lockOf(event.getBlock()) != null) {
      event.setCancelled(true);
    }
  }

  /** Withers, endermen, ravagers and every other mob leave locked blocks alone. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onEntityChange(EntityChangeBlockEvent event) {
    if (locks.lockOf(event.getBlock()) != null) {
      event.setCancelled(true);
    }
  }

  private boolean resistsExplosion(Block block) {
    var lock = locks.lockOf(block);
    return lock != null && !lock.options().flags().explosions();
  }

  private LockAccess.Movement restriction(Player player, Inventory top) {
    var result = LockAccess.Movement.FULL;
    for (var location : Chests.locations(top)) {
      result = stricter(result, locks.movement(player, Guard.world(location).getBlockAt(location)));
    }
    return result;
  }

  private static LockAccess.Movement stricter(
      LockAccess.Movement current, LockAccess.Movement next) {
    if (current == LockAccess.Movement.NONE || next == LockAccess.Movement.NONE) {
      return LockAccess.Movement.NONE;
    }
    if (current == LockAccess.Movement.LOOK || next == LockAccess.Movement.LOOK) {
      return LockAccess.Movement.LOOK;
    }
    if (current == next || next == LockAccess.Movement.FULL) {
      return current;
    }
    if (current == LockAccess.Movement.FULL) {
      return next;
    }
    return LockAccess.Movement.LOOK;
  }

  private static boolean takesFrom(InventoryClickEvent event) {
    if (event.getClick() == ClickType.DOUBLE_CLICK) {
      return true;
    }
    var top = event.getView().getTopInventory();
    var clicked = event.getClickedInventory();
    if (clicked == null || !clicked.equals(top)) {
      return false;
    }
    return switch (event.getClick()) {
      case SHIFT_LEFT, SHIFT_RIGHT, DROP, CONTROL_DROP -> occupied(event.getCurrentItem());
      case NUMBER_KEY, SWAP_OFFHAND -> true;
      default -> occupied(event.getCurrentItem());
    };
  }

  private static boolean putsInto(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    var clicked = event.getClickedInventory();
    if (clicked == null) {
      return false;
    }
    if (clicked.equals(top)) {
      return switch (event.getClick()) {
        case NUMBER_KEY, SWAP_OFFHAND -> true;
        case SHIFT_LEFT, SHIFT_RIGHT, DROP, CONTROL_DROP, DOUBLE_CLICK -> false;
        default -> occupied(event.getCursor());
      };
    }
    return event.isShiftClick() && occupied(event.getCurrentItem());
  }

  private static boolean occupied(@Nullable ItemStack stack) {
    return stack != null && !stack.getType().isAir();
  }

  private static String refusal(LockAccess.Movement movement) {
    return switch (movement) {
      case PUT -> "This lock only accepts items.";
      case TAKE -> "This lock only gives items.";
      case LOOK, NONE -> "This lock is display only.";
      case FULL -> "This lock is open.";
    };
  }
}
