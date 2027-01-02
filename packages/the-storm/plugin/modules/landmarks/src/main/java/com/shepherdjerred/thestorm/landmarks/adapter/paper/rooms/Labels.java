package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Display;
import org.bukkit.entity.TextDisplay;

/** Words that hang in the air and turn to whoever looks at them. */
final class Labels {
  private static final int WIDTH = 160;

  private final Scene scene;
  private final List<TextDisplay> shown = new ArrayList<>();

  Labels(Scene scene) {
    this.scene = scene;
  }

  boolean empty() {
    return shown.isEmpty();
  }

  void show(Spot at, String text, NamedTextColor color) {
    shown.add(
        scene
            .world()
            .spawn(
                scene.location(at),
                TextDisplay.class,
                display -> {
                  display.setPersistent(false);
                  display.setBillboard(Display.Billboard.CENTER);
                  display.setLineWidth(WIDTH);
                  display.text(Component.text(text, color));
                }));
  }

  void hide() {
    shown.forEach(TextDisplay::remove);
    shown.clear();
  }
}
