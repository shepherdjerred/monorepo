package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.snapshot.DeliveryProof;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** The mover's saved arrival wins over a refund after an interrupted database confirmation. */
public final class TeleportProof {
  private static final NamespacedKey KEY = new NamespacedKey("thestorm", "paid_arrival");

  private TeleportProof() {}

  public static TeleportPayments.ArrivalReader reader(ModuleContext context) {
    var data = context.services().find(SavedPlayerData.class);
    return mover -> data.orElseThrow().marker(mover, KEY);
  }

  static CompletableFuture<Void> save(
      Player mover, TeleportPayments.Charge payment, Instant now, @Nullable DeliveryProof proof) {
    if (payment.attempt().isEmpty()) return CompletableFuture.completedFuture(null);
    var marker = TeleportPayments.marker(payment, now);
    mover.getPersistentDataContainer().set(KEY, PersistentDataType.STRING, marker);
    return proof == null ? CompletableFuture.completedFuture(null) : proof.save(mover, KEY, marker);
  }
}
