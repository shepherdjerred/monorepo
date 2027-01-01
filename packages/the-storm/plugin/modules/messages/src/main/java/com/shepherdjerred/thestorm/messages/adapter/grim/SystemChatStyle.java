package com.shepherdjerred.thestorm.messages.adapter.grim;

import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBT;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTCompound;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTList;
import com.shepherdjerred.thestorm.core.text.HouseStyle;

/** Unwraps rendered player chat while keeping native and plugin components intact. */
final class SystemChatStyle {
  private SystemChatStyle() {}

  static NBT render(NBT message) {
    if (message instanceof NBTCompound line) {
      var children = line.getTagOfTypeOrNull("extra", NBTList.class);
      if (children != null
          && children.size() == 1
          && HouseStyle.CHANNEL_TRANSLATION.equals(line.getStringTagValueOrNull("translate"))) {
        return children.getTag(0);
      }
    }
    return message;
  }
}
