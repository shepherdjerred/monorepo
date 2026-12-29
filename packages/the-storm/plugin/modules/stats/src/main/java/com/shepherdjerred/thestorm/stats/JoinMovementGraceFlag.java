package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickEvidenceTracker;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickExemptionListener.KickHandling;
import com.shepherdjerred.thestorm.stats.domain.JoinMovementGrace;
import com.shepherdjerred.thestorm.stats.domain.KickExemptionConfig;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/** Refreshes the server-wide flag separately from the Paper and packet event paths. */
final class JoinMovementGraceFlag {
  private final ModuleContext context;
  private final UUID actor;
  private final AtomicBoolean enabled = new AtomicBoolean();
  private final JoinMovementGrace policy = new JoinMovementGrace(enabled::get);

  JoinMovementGraceFlag(ModuleContext context, UUID actor) {
    this.context = context;
    this.actor = actor;
    refresh();
  }

  KickHandling kickHandling(KickExemptionConfig limits, KickEvidenceTracker evidence) {
    return new KickHandling(new KickExemptions(limits), evidence, policy);
  }

  void refresh() {
    context
        .services()
        .find(ManagedGameplay.class)
        .ifPresent(gameplay -> {
          var _ =
              gameplay
                  .enabled(ManagedGameplay.JOIN_MOVEMENT_GRACE, actor)
                  .whenComplete((answer, failure) -> {
                    enabled.set(failure == null && answer);
                    if (failure != null) {
                      context.logger().warn("Could not read the join movement grace flag", failure);
                    }
                  });
        });
  }
}
