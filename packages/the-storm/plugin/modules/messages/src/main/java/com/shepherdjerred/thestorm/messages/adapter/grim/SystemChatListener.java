package com.shepherdjerred.thestorm.messages.adapter.grim;

import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerPriority;
import ac.grim.grimac.shaded.packetevents.event.PacketSendEvent;
import ac.grim.grimac.shaded.packetevents.netty.buffer.ByteBufHelper;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBT;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTString;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.wrapper.PacketWrapper;

/** Formats the final server chat line, including direct sends by other plugins. */
public final class SystemChatListener extends PacketListenerAbstract {
  private SystemChatListener() {
    super(PacketListenerPriority.HIGHEST);
  }

  public static Runnable register() {
    var events = PacketEvents.getAPI().getEventManager();
    var listener = events.registerListener(new SystemChatListener());
    return () -> events.unregisterListener(listener);
  }

  @Override
  public void onPacketSend(PacketSendEvent event) {
    if (event.isCancelled() || event.getPacketType() != PacketType.Play.Server.SYSTEM_CHAT_MESSAGE)
      return;
    var packet = new SystemChat(event);
    var rendered = packet.overlay ? packet.message : SystemChatStyle.render(packet.message);
    if (rendered.equals(packet.message)) {
      return;
    }
    packet.message = rendered;
    event.setLastUsedWrapper(packet);
    event.markForReEncode(true);
  }

  /** Paper's native component NBT stays intact through ViaVersion, including numeric arguments. */
  private static final class SystemChat extends PacketWrapper<SystemChat> {
    private NBT message = new NBTString("");
    private boolean overlay;

    SystemChat(PacketSendEvent event) {
      super(event, false);
      var previous = event.getLastUsedWrapper();
      if (previous != null && event.needsReEncode()) readEdited(previous);
      else read();
    }

    /** A previous listener's pending edits have not been written back to the channel buffer yet. */
    private void readEdited(PacketWrapper<?> previous) {
      var wire = getBuffer();
      var temporary = ByteBufHelper.allocateNewBuffer(wire);
      synchronized (previous.bufferLock) {
        var original = previous.getBuffer();
        try {
          previous.setBuffer(temporary);
          previous.write();
          setBuffer(temporary);
          read();
        } finally {
          previous.setBuffer(original);
          setBuffer(wire);
          var _ = ByteBufHelper.release(temporary);
        }
      }
    }

    @Override
    public void read() {
      message = readUnlimitedNBTRaw();
      overlay = readBoolean();
    }

    @Override
    public void write() {
      writeNBTRaw(message);
      writeBoolean(overlay);
    }

    @Override
    public void copy(SystemChat other) {
      message = other.message;
      overlay = other.overlay;
    }
  }
}
