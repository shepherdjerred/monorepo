package com.shepherdjerred.thestorm.npcs.domain.ambient;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Banter;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Gift;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Profile;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.BanterEntry;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.GiftEntry;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.ProfileEntry;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.dialogue.DialogueCheck;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Validates {@link AmbienceFile} against loaded NPC definitions into {@link AmbienceConfig}. */
public final class AmbienceCompiler {

  private static final int MAX_GIFT_AMOUNT = 16;
  private static final double MAX_RADIUS = 64.0;
  private static final int MAX_COOLDOWN_SECONDS = 3600;

  private final String source;
  private final Set<String> npcIds;
  private final List<ContentProblem> problems = new ArrayList<>();

  private AmbienceCompiler(String source, Set<String> npcIds) {
    this.source = source;
    this.npcIds = npcIds;
  }

  /** Validates {@code file} against {@code content}. */
  public static Result<AmbienceConfig, List<ContentProblem>> compile(
      String source, AmbienceFile file, Content content) {
    return compile(source, file, content.npcs().keySet());
  }

  /** Validates {@code file} against the known {@code npcIds}. */
  public static Result<AmbienceConfig, List<ContentProblem>> compile(
      String source, AmbienceFile file, Set<String> npcIds) {
    return new AmbienceCompiler(source, npcIds).run(file);
  }

  private Result<AmbienceConfig, List<ContentProblem>> run(AmbienceFile file) {
    checkRadius("particleRadius", file.particleRadius());
    checkRadius("chatterRadius", file.chatterRadius());
    checkRadius("banterRadius", file.banterRadius());
    checkRadius("giftProximityRadius", file.giftProximityRadius());
    checkSeconds("playerQuietSeconds", file.playerQuietSeconds());
    checkCooldownRange(
        "barkCooldown", file.barkCooldownMinSeconds(), file.barkCooldownMaxSeconds());
    checkCooldownRange(
        "banterCooldown", file.banterCooldownMinSeconds(), file.banterCooldownMaxSeconds());
    var profiles = compileProfiles(file.profiles());
    var gifts = compileGifts(file.gifts());
    var banter = compileBanter(file.banter());
    if (!problems.isEmpty()) {
      return Result.err(List.copyOf(problems));
    }
    return Result.ok(
        new AmbienceConfig(
            file.particleRadius(),
            file.chatterRadius(),
            file.banterRadius(),
            file.giftProximityRadius(),
            file.playerQuietSeconds(),
            file.barkCooldownMinSeconds(),
            file.barkCooldownMaxSeconds(),
            file.banterCooldownMinSeconds(),
            file.banterCooldownMaxSeconds(),
            profiles,
            gifts,
            banter));
  }

  private Map<String, Profile> compileProfiles(Map<String, ProfileEntry> entries) {
    var result = new LinkedHashMap<String, Profile>();
    for (var item : entries.entrySet()) {
      var npcId = item.getKey();
      var entry = item.getValue();
      var path = "profiles." + npcId;
      checkKnownNpc(path, npcId);
      var effect = AmbientEffect.byId(entry.effect());
      if (effect.isEmpty()) {
        fail(
            path + ".effect",
            "effect must be one of "
                + Arrays.stream(AmbientEffect.values()).map(AmbientEffect::id).toList());
      }
      for (var i = 0; i < entry.barks().size(); i++) {
        checkNonBlank(path + ".barks[" + i + "]", entry.barks().get(i));
      }
      effect.ifPresent(value -> result.put(npcId, new Profile(value, entry.barks())));
    }
    return result;
  }

  private Map<String, Gift> compileGifts(Map<String, GiftEntry> entries) {
    var result = new LinkedHashMap<String, Gift>();
    var seenActions = new HashSet<String>();
    for (var item : entries.entrySet()) {
      var npcId = item.getKey();
      var entry = item.getValue();
      var path = "gifts." + npcId;
      checkKnownNpc(path, npcId);
      checkGiftEntry(path, entry, seenActions);
      result.put(
          npcId,
          new Gift(
              npcId,
              entry.actionId(),
              entry.material(),
              entry.amount(),
              entry.spontaneous(),
              entry.message(),
              entry.claimedMessage()));
    }
    return result;
  }

  private void checkGiftEntry(String path, GiftEntry entry, Set<String> seenActions) {
    if (!DialogueCheck.ACTION_ID.matcher(entry.actionId()).matches()) {
      fail(path + ".actionId", "actionId must be namespaced, such as npcs.gift.bakery_bread");
    } else if (!seenActions.add(entry.actionId())) {
      fail(path + ".actionId", "duplicate gift actionId " + entry.actionId());
    }
    checkNonBlank(path + ".material", entry.material());
    if (entry.amount() < 1 || entry.amount() > MAX_GIFT_AMOUNT) {
      fail(path + ".amount", "amount must be 1.." + MAX_GIFT_AMOUNT + ": " + entry.amount());
    }
    checkNonBlank(path + ".message", entry.message());
    checkNonBlank(path + ".claimedMessage", entry.claimedMessage());
  }

  private List<Banter> compileBanter(List<BanterEntry> entries) {
    var result = new ArrayList<Banter>();
    for (var i = 0; i < entries.size(); i++) {
      var entry = entries.get(i);
      var path = "banter[" + i + "]";
      checkKnownNpc(path + ".first", entry.first());
      checkKnownNpc(path + ".second", entry.second());
      if (entry.first().equals(entry.second())) {
        fail(path + ".second", "banter requires two different NPCs: " + entry.first());
      }
      checkNonBlank(path + ".firstLine", entry.firstLine());
      checkNonBlank(path + ".secondLine", entry.secondLine());
      result.add(new Banter(entry.first(), entry.second(), entry.firstLine(), entry.secondLine()));
    }
    return result;
  }

  private void checkKnownNpc(String path, String npcId) {
    if (!npcIds.contains(npcId)) {
      fail(path, "unknown NPC id " + npcId);
    }
  }

  private void checkRadius(String path, double value) {
    if (!Double.isFinite(value) || value <= 0 || value > MAX_RADIUS) {
      fail(path, path + " must be >0.." + MAX_RADIUS + ": " + value);
    }
  }

  private void checkSeconds(String path, int value) {
    if (value < 1 || value > MAX_COOLDOWN_SECONDS) {
      fail(path, path + " must be 1.." + MAX_COOLDOWN_SECONDS + ": " + value);
    }
  }

  private void checkCooldownRange(String prefix, int min, int max) {
    checkSeconds(prefix + "MinSeconds", min);
    checkSeconds(prefix + "MaxSeconds", max);
    if (max < min) {
      fail(prefix + "MaxSeconds", prefix + "MaxSeconds must be >= " + prefix + "MinSeconds");
    }
  }

  private void checkNonBlank(String path, String value) {
    if (value.isBlank()) {
      fail(path, "must not be blank");
    }
  }

  private void fail(String path, String message) {
    problems.add(new ContentProblem(source, path, message));
  }
}
