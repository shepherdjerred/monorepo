package com.shepherdjerred.thestorm.sndbots.domain.chat;

import com.shepherdjerred.thestorm.sndbots.domain.SndbotsCopy;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Lines;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Lines.Placeholder;
import java.util.Map;
import java.util.UUID;

/** Resolves human names and placeholders in bot chat lines. */
final class ChatLineRenderer {
  private ChatLineRenderer() {}

  static String humanName(ChatScene scene, UUID human) {
    return scene.member(human).map(ChatScene.Member::name).orElseGet(SndbotsCopy::chatDefaultHuman);
  }

  static String fill(String template, Map<Placeholder, String> values) {
    var text = template;
    for (var placeholder : Lines.placeholdersOf(template)) {
      var value = values.get(placeholder);
      if (value == null) {
        throw new IllegalArgumentException(
            "no value for {" + placeholder.key() + "} in: '" + template + "'");
      }
      text = text.replace("{" + placeholder.key() + "}", value);
    }
    return text;
  }
}
