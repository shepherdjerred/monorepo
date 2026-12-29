package com.shepherdjerred.thestorm.safety.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.MuteLookup;
import com.shepherdjerred.thestorm.core.safety.ContentSafety;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.safety.app.SafetyService;
import com.shepherdjerred.thestorm.safety.domain.ContentRules;
import com.shepherdjerred.thestorm.safety.domain.SafetyCopy;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.Collections;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.PrepareAnvilEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.inventory.view.AnvilView;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** New item/entity names remain invisible until approved. */
public final class NameGate implements Listener {
  static final String APPROVED_NAME_HASH_KEY = "approved_name_hash";
  private static final Duration ANVIL_SETTLE_DELAY = Duration.ofMillis(600);
  private static final double MAX_TAG_DISTANCE_SQUARED = 100.0;
  private static final int STORAGE_SLOTS = 36;
  private static final int OFF_HAND_SLOT = 40;

  private record AnvilSnapshot(
      AnvilView view,
      @Nullable ItemStack input,
      @Nullable ItemStack addition,
      ItemStack approved) {}

  private record TagTarget(
      Entity entity, @Nullable Component previousName, EquipmentSlot hand, Component name) {}

  private final ModuleContext context;
  private final ContentSafety safety;
  private final ContentAdmission admission;
  private final MuteLookup mutes;
  private final NamespacedKey approvedNameHashKey;
  private final Function<ItemMeta, String> metaSerializer;
  private final Set<Event> replay = Collections.newSetFromMap(new IdentityHashMap<>());
  private final Map<UUID, UUID> anvilEdits = new HashMap<>();

  public NameGate(ModuleContext context, ContentSafety safety) {
    this(context, safety, ItemMeta::getAsString);
  }

  NameGate(ModuleContext context, ContentSafety safety, Function<ItemMeta, String> metaSerializer) {
    this.context = context;
    this.safety = safety;
    this.admission = new ContentAdmission(context, safety);
    this.mutes = MuteLookup.from(context.services());
    this.approvedNameHashKey = new NamespacedKey(context.plugin(), APPROVED_NAME_HASH_KEY);
    this.metaSerializer = metaSerializer;
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void anvil(PrepareAnvilEvent event) {
    if (!(event.getView().getPlayer() instanceof Player player)) return;
    var result = event.getResult();
    var rename = event.getView().getRenameText();
    if (result == null || rename == null || rename.isBlank()) return;
    var approved = result.clone();
    var view = event.getView();
    var inventory = event.getInventory();
    var snapshot =
        new AnvilSnapshot(
            view, cloneItem(inventory.getItem(0)), cloneItem(inventory.getItem(1)), approved);
    var draft =
        new ContentAdmission.Draft(
            "item-name",
            "item-viewers",
            rename,
            serializeMeta(approved),
            "anvil:" + inventory.getLocation());
    var typed = admission.submission(player, draft);
    admission.observe(typed, "anvil-input");
    anvilEdits.put(player.getUniqueId(), typed.id());
    event.setResult(null);
    // Every keystroke is evidence, but only the settled name needs an external review.
    context
        .scheduler()
        .runOnMainThreadLater(
            ANVIL_SETTLE_DELAY, () -> settleAnvil(player, typed.id(), draft, snapshot));
  }

  private void settleAnvil(
      Player player, UUID typedId, ContentAdmission.Draft draft, AnvilSnapshot snapshot) {
    if (!anvilEdits.remove(player.getUniqueId(), typedId)) return;
    if (!player.isOnline()
        || !player.getOpenInventory().equals(snapshot.view())
        || !draft.text().equals(snapshot.view().getRenameText())) return;
    admission.publishFailOpen(
        player,
        admission.submission(player, draft),
        () -> applyAnvilResult(player, draft.text(), snapshot));
  }

  private String applyAnvilResult(Player player, String rename, AnvilSnapshot snapshot) {
    var view = snapshot.view();
    var inventory = view.getTopInventory();
    if (!player.getOpenInventory().equals(view)
        || !Objects.equals(snapshot.input(), inventory.getItem(0))
        || !Objects.equals(snapshot.addition(), inventory.getItem(1))
        || !rename.equals(view.getRenameText())) return "stale-edit";
    var approved = snapshot.approved();
    if (approved.getType() == Material.NAME_TAG) {
      stampApprovedName(approved, approvedPlainName(approved, rename));
    }
    inventory.setItem(2, approved);
    return "anvil-name-approved";
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void nameTag(PlayerInteractEntityEvent event) {
    if (replay.remove(event)) return;
    var player = event.getPlayer();
    var entity = event.getRightClicked();
    var hand = event.getHand();
    var original = player.getInventory().getItem(hand).clone();
    if (original.getType() != Material.NAME_TAG
        || !original.hasItemMeta()
        || !(entity instanceof LivingEntity)
        || entity instanceof Player) return;
    var meta = original.getItemMeta();
    var name = meta.displayName();
    if (name == null) return;
    var plainName = plainText(name);
    var submission =
        admission.submission(
            player,
            new ContentAdmission.Draft(
                "entity-name",
                "entity-viewers",
                plainName,
                metaSerializer.apply(meta),
                entity.getUniqueId().toString()));
    if (hasApprovedNameHash(meta, plainName)) {
      handlePreapprovedNameTag(event, player, submission);
      return;
    }
    var target = new TagTarget(entity, entity.customName(), hand, name);
    event.setCancelled(true);
    player.sendActionBar(Component.text(SafetyCopy.nameChecking(), NamedTextColor.GRAY));
    admission.publishFailOpen(player, submission, () -> applyNameTag(player, target));
  }

  private void handlePreapprovedNameTag(
      PlayerInteractEntityEvent event, Player player, ContentSubmission submission) {
    if (mutes.isMuted(player.getUniqueId())) {
      event.setCancelled(true);
      player.sendMessage(
          Component.text(
              SafetyCopy.admissionNotPublished("none", SafetyCopy.reasonMuted(), submission.id())));
      admission.observe(submission, "block");
      return;
    }
    var instant = instantBlock(submission);
    if (instant.isPresent()) {
      var block = instant.orElseThrow();
      event.setCancelled(true);
      player.sendMessage(
          Component.text(
              SafetyCopy.admissionNotPublished(block.category(), block.reason(), submission.id())));
      recordInstantBlock(submission, block);
      return;
    }
    admission.observe(submission, "entity-renamed-preapproved");
  }

  private String applyNameTag(Player player, TagTarget target) {
    var entity = target.entity();
    var hand = target.hand();
    var plainName = plainText(target.name());
    if (!entityReachable(player, entity)
        || findMatchingTagSlot(player, hand, plainName) < 0
        || !Objects.equals(target.previousName(), entity.customName())) {
      player.sendMessage(Component.text(SafetyCopy.nameRetry()));
      return "stale-edit";
    }
    if (deniedByProtection(player, entity, hand)) return "denied-by-entity-protection";
    var slot = findMatchingTagSlot(player, hand, plainName);
    if (!entityReachable(player, entity) || slot < 0) {
      player.sendMessage(Component.text(SafetyCopy.nameRetry()));
      return "stale-edit";
    }
    applyName(entity, target.name());
    if (player.getGameMode() != GameMode.CREATIVE) {
      consumeOne(player.getInventory(), slot);
    }
    player.sendMessage(Component.text(SafetyCopy.nameApproved()));
    return "entity-renamed";
  }

  private boolean deniedByProtection(Player player, Entity entity, EquipmentSlot hand) {
    var approved = new PlayerInteractEntityEvent(player, entity, hand);
    replay.add(approved);
    try {
      context.plugin().getServer().getPluginManager().callEvent(approved);
    } finally {
      replay.remove(approved);
    }
    return approved.isCancelled();
  }

  private Optional<ContentRules.InstantBlock> instantBlock(ContentSubmission submission) {
    if (safety instanceof SafetyService service) return service.instantBlock(submission);
    return ContentRules.instantBlock(
        submission.text(), submission.name(), ContentRules.RecentWindow.EMPTY, false);
  }

  private void recordInstantBlock(ContentSubmission submission, ContentRules.InstantBlock block) {
    if (safety instanceof SafetyService service) {
      var _ =
          service
              .recordInstantBlock(submission, block)
              .exceptionally(failure -> {
                context
                    .logger()
                    .error("Stage-1 block persistence failed for {}", submission.id(), failure);
                return null;
              });
      return;
    }
    admission.observe(submission, "block");
  }

  private boolean hasApprovedNameHash(ItemMeta meta, String plainName) {
    var stored =
        meta.getPersistentDataContainer().get(approvedNameHashKey, PersistentDataType.STRING);
    return stored != null && stored.equals(sha256Hex(plainName));
  }

  private void stampApprovedName(ItemStack item, String plainName) {
    item.editMeta(meta ->
        meta.getPersistentDataContainer()
            .set(approvedNameHashKey, PersistentDataType.STRING, sha256Hex(plainName)));
  }

  private String serializeMeta(ItemStack item) {
    return item.hasItemMeta() ? metaSerializer.apply(item.getItemMeta()) : "{}";
  }

  private static String approvedPlainName(ItemStack item, String fallback) {
    if (!item.hasItemMeta()) return fallback;
    var displayName = item.getItemMeta().displayName();
    return displayName != null ? plainText(displayName) : fallback;
  }

  private static void applyName(Entity entity, Component name) {
    entity.customName(name);
    if (entity instanceof Mob mob) mob.setPersistenceRequired(true);
  }

  private static boolean entityReachable(Player player, Entity entity) {
    var at = player.getLocation();
    return entity.isValid()
        && !entity.isDead()
        && at != null
        && entity.getWorld().equals(player.getWorld())
        && entity.getLocation().distanceSquared(at) <= MAX_TAG_DISTANCE_SQUARED;
  }

  private static int findMatchingTagSlot(Player player, EquipmentSlot hand, String plainName) {
    var inventory = player.getInventory();
    var preferred = hand == EquipmentSlot.OFF_HAND ? OFF_HAND_SLOT : inventory.getHeldItemSlot();
    if (matchesNameTag(inventory.getItem(preferred), plainName)) return preferred;
    for (var slot = 0; slot < STORAGE_SLOTS; slot++) {
      if (slot != preferred && matchesNameTag(inventory.getItem(slot), plainName)) return slot;
    }
    if (preferred != OFF_HAND_SLOT && matchesNameTag(inventory.getItem(OFF_HAND_SLOT), plainName)) {
      return OFF_HAND_SLOT;
    }
    return -1;
  }

  private static boolean matchesNameTag(@Nullable ItemStack item, String expectedPlainName) {
    if (item == null || item.getType() != Material.NAME_TAG || item.getAmount() < 1) return false;
    if (!item.hasItemMeta()) return false;
    var displayName = item.getItemMeta().displayName();
    return displayName != null && plainText(displayName).equals(expectedPlainName);
  }

  private static void consumeOne(PlayerInventory inventory, int slot) {
    var stack = inventory.getItem(slot);
    if (stack == null) return;
    if (stack.getAmount() <= 1) {
      inventory.setItem(slot, null);
    } else {
      var remainder = stack.clone();
      remainder.setAmount(stack.getAmount() - 1);
      inventory.setItem(slot, remainder);
    }
  }

  private static @Nullable ItemStack cloneItem(@Nullable ItemStack item) {
    return item == null ? null : item.clone();
  }

  private static String plainText(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  static String sha256Hex(String text) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(digest.digest(text.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException("SHA-256 is required by Java", impossible);
    }
  }
}
