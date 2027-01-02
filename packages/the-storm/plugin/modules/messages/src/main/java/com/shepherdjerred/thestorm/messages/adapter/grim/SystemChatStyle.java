package com.shepherdjerred.thestorm.messages.adapter.grim;

import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBT;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTByte;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTCompound;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTList;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTString;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;

/** Adds the server frame around an unlabelled native component or plugin notice. */
final class SystemChatStyle {
  private static final String BRAND = HouseStyle.BRAND.asHexString();

  private SystemChatStyle() {}

  static NBT render(NBT message) {
    if (!(message instanceof NBTCompound line)) return frame(message);
    if (alreadyStyled(line)) return line;
    var children = line.getTagOfTypeOrNull("extra", NBTList.class);
    if (children == null || children.isEmpty()) return frame(line);
    if (HouseStyle.CHANNEL_TRANSLATION.equals(line.getStringTagValueOrNull("translate"))
        && children.size() == 1) return children.getTag(0);
    if ("[".equals(line.getStringTagValueOrNull("text"))
        && children.getTag(0) instanceof NBTCompound label
        && BRAND.equalsIgnoreCase(label.getStringTagValueOrNull("color"))) return line;
    return frame(line);
  }

  private static boolean alreadyStyled(NBTCompound line) {
    var literal = line.getStringTagValueOrNull("text");
    if (literal != null && (literal.startsWith(" ") || literal.matches("\\[[^\\]]+\\].*"))) {
      return true;
    }
    return line.getTagOfTypeOrNull("bold", NBTByte.class) != null
        && BRAND.equalsIgnoreCase(line.getStringTagValueOrNull("color"));
  }

  private static NBTCompound frame(NBT message) {
    var frame = text("[", "dark_gray");
    var children = NBTList.createCompoundList();
    children.addTag(text(MessagesCopy.labelServer(), BRAND));
    children.addTag(text("]: ", "dark_gray"));
    var body = text("", "gray");
    var content = NBTList.createCompoundList();
    content.addTagOrWrap(bodyColor(message));
    body.setTag("extra", content);
    children.addTag(body);
    frame.setTag("extra", children);
    return frame;
  }

  private static NBT bodyColor(NBT message) {
    if (!(message instanceof NBTCompound line)) return message;
    var color = line.getStringTagValueOrNull("color");
    if (color == null) return message;
    var bodyColor =
        switch (color) {
          case "red", "dark_red" -> "red";
          case "green", "dark_green" -> "green";
          default -> "gray";
        };
    if (bodyColor.equals(color)) return message;
    var colored = line.copy();
    colored.setTag("color", new NBTString(bodyColor));
    return colored;
  }

  private static NBTCompound text(String text, String color) {
    var component = new NBTCompound();
    component.setTag("text", new NBTString(text));
    component.setTag("color", new NBTString(color));
    return component;
  }
}
