package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.GameActivity;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import java.util.List;
import java.util.UUID;

/** Observes accepted transitions, excluding bot identities. */
final class MatchAnalytics {
  private final GameActivity activity;
  private MatchSnapshot.PhaseKind phase = MatchSnapshot.PhaseKind.LOBBY;
  private List<UUID> participants = List.of();

  MatchAnalytics(GameActivity activity) {
    this.activity = activity;
  }

  void accept(MatchNotification notification) {
    var after = notification.after();
    joins(notification);
    var humans =
        after.combatants().stream()
            .map(MatchSnapshot.CombatantView::id)
            .filter(CombatantId.Human.class::isInstance)
            .map(CombatantId::uuid)
            .toList();
    if (phase != MatchSnapshot.PhaseKind.LIVE && after.phase() == MatchSnapshot.PhaseKind.LIVE)
      activity.started(humans);
    if (phase == MatchSnapshot.PhaseKind.LIVE
        && (after.phase() == MatchSnapshot.PhaseKind.ENDED
            || after.phase() == MatchSnapshot.PhaseKind.RESETTING))
      activity.completed(participants);
    for (var effect : notification.effects()) {
      if (effect instanceof MatchEffect.Restore(var id) && id instanceof CombatantId.Human human)
        activity.left(human.uuid());
    }
    phase = after.phase();
    participants = humans;
  }

  /** Humans entering the lobby, or coming back to a match they left, join the game. */
  private void joins(MatchNotification notification) {
    if (notification.event() instanceof MatchEvent.Rejoin(var back)
        && back instanceof CombatantId.Human human) {
      activity.joined(human.uuid());
    }
    for (var effect : notification.effects()) {
      if (effect instanceof MatchEffect.EnterLobby(var id)
          && id instanceof CombatantId.Human human) {
        activity.joined(human.uuid());
      }
    }
  }
}
