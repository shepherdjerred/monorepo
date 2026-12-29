package com.shepherdjerred.thestorm.safety.adapter.paper;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.safety.ContentPublication;
import com.shepherdjerred.thestorm.core.safety.ContentReview;
import com.shepherdjerred.thestorm.core.safety.ContentSafety;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.safety.domain.SafetyCopy;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** Resumes approved operations on the main thread; listeners never wait on storage or HTTP. */
final class ContentAdmission {
  static final String FAIL_OPEN_METRIC = "thestorm_safety_fail_open_total";
  private static final String FAIL_OPEN_HELP =
      "Content publications allowed fail-open because moderation screening was unavailable.";

  private final ModuleContext context;
  private final ContentSafety safety;
  private final GameMetrics.Counter failOpens;

  ContentAdmission(ModuleContext context, ContentSafety safety) {
    this.context = context;
    this.safety = safety;
    this.failOpens =
        context
            .services()
            .require(GameMetrics.class)
            .counter(FAIL_OPEN_METRIC, FAIL_OPEN_HELP, List.of("surface"));
  }

  record Draft(String surface, String audience, String text, String components, String object) {}

  private record Attempt(
      Player player, ContentSubmission submission, Supplier<String> publish, Instant deadline) {}

  ContentSubmission submission(Player player, Draft draft) {
    return new ContentSubmission(
        ContentSubmission.newId(context.random()),
        player.getUniqueId(),
        player.getName(),
        draft.surface(),
        draft.audience(),
        draft.text(),
        draft.components(),
        draft.object());
  }

  void publish(Player player, ContentSubmission submission, Supplier<String> publish) {
    var deadline = context.time().instant().plusSeconds(30);
    submit(new Attempt(player, submission, publish, deadline), false);
  }

  void publishFailOpen(Player player, ContentSubmission submission, Supplier<String> publish) {
    var deadline = context.time().instant().plusSeconds(30);
    submit(new Attempt(player, submission, publish, deadline), true);
  }

  private void submit(Attempt attempt, boolean allowOnFailure) {
    var _ =
        safety
            .check(attempt.submission())
            .whenCompleteAsync(
                (review, failure) -> {
                  if (failure != null) {
                    if (allowOnFailure) failOpen(attempt, failure);
                    else failClosed(attempt, failure);
                    return;
                  }
                  completeReview(attempt, review);
                },
                context.scheduler().mainThread());
  }

  private void failClosed(Attempt attempt, Throwable failure) {
    var submission = attempt.submission();
    context
        .logger()
        .error(
            "Content screening failed; submission {} remains unpublished",
            submission.id(),
            failure);
    var player = attempt.player();
    if (player.isOnline())
      player.sendMessage(Component.text(SafetyCopy.admissionUnavailable(submission.id())));
  }

  private void failOpen(Attempt attempt, Throwable failure) {
    var submission = attempt.submission();
    context
        .logger()
        .warn(
            "Content screening unavailable for {} ({}); allowing fail-open",
            submission.id(),
            submission.surface(),
            failure);
    failOpens.increment(submission.surface());
    String outcome;
    if (!attempt.player().isOnline() || !context.time().instant().isBefore(attempt.deadline())) {
      outcome = "unavailable-stale";
    } else {
      outcome = "unavailable-allowed:" + deliver(attempt, false);
    }
    record(submission.id(), outcome);
  }

  private void completeReview(Attempt attempt, ContentReview review) {
    var player = attempt.player();
    var submission = attempt.submission();
    String outcome;
    if (!context.time().instant().isBefore(attempt.deadline())) outcome = "publication-expired";
    else if (!player.isOnline()) outcome = "disconnected";
    else if (!review.allowed()) {
      outcome = review.decision();
      reject(player, submission, review);
    } else outcome = deliver(attempt, review.screened());
    record(submission.id(), outcome);
  }

  private String deliver(Attempt attempt, boolean screened) {
    var id = attempt.submission().id();
    return apply(id, () -> ContentPublication.deliver(id, screened, attempt.publish()));
  }

  private String apply(UUID submission, Supplier<String> publish) {
    try {
      return publish.get();
    } catch (RuntimeException error) {
      context.logger().error("Approved content could not be applied: {}", submission, error);
      return "apply-failed";
    }
  }

  private void reject(Player player, ContentSubmission submission, ContentReview review) {
    player.sendMessage(
        Component.text(
            SafetyCopy.admissionNotPublished(review.category(), review.reason(), submission.id())));
    if (review.category().equals("advertising")
        && review.decision().equals("block")
        && review.confidence() >= .98) record(submission.id(), "advertising-warned");
  }

  void record(UUID id, String outcome) {
    var _ =
        safety
            .finish(id, outcome)
            .exceptionally(failure -> {
              context.logger().error("Could not persist content outcome {}", id, failure);
              return null;
            });
  }

  void observe(ContentSubmission submission, String outcome) {
    var _ =
        safety
            .observe(submission, outcome)
            .exceptionally(failure -> {
              context.logger().error("Evidence write failed: {}", submission.id(), failure);
              return null;
            });
  }
}
