package com.shepherdjerred.thestorm.chat.app;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.List;
import java.util.UUID;

/** The common communication boundary used by letters as well as private chat. */
public interface MessagingPolicy {
  record LetterPolicy(int maxLength, boolean recipientIdentityEnabled) {}

  record Attempt(
      UUID sender,
      String realName,
      boolean staff,
      boolean bypass,
      UUID recipient,
      String text,
      LetterPolicy policy) {}

  /** Who is writing a letter to several players at once. */
  record Author(UUID id, String realName, boolean staff, boolean bypass) {}

  /** One addressee of a batch letter and whether their identity settings are managed here. */
  record Addressee(UUID id, boolean identityEnabled) {}

  /** One letter text sent to every addressee. */
  record BatchAttempt(Author author, String text, int maxLength, List<Addressee> addressees) {}

  /**
   * The outcome of a batch check: the accepted text, the addressees it may be delivered to, and the
   * addressees refused (ignoring the author or opted out of messages) without saying which.
   */
  record BatchVerdict(String text, List<UUID> deliverable, List<UUID> refused) {}

  Result<String, String> letter(Attempt attempt);

  /**
   * Checks one letter to several recipients. The author's mute, blank and repeat rules run once;
   * the ignore and identity checks run for each addressee. The author is never an addressee.
   */
  Result<BatchVerdict, String> letterToMany(BatchAttempt attempt);

  void delivered(UUID sender, String text);
}
