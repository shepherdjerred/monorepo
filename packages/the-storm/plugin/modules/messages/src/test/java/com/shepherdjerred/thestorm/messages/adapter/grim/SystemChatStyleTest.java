package com.shepherdjerred.thestorm.messages.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;

import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTCompound;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTList;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTLong;
import ac.grim.grimac.shaded.packetevents.protocol.nbt.NBTString;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import org.junit.jupiter.api.Test;

final class SystemChatStyleTest {
  @Test
  void keepsNativeTranslationsInteractiveTextAndNumericArgumentsWithoutAFrame() {
    var reply = new NBTCompound();
    reply.setTag("translate", new NBTString("commands.time.query.timeline"));
    var args = NBTList.createCompoundList();
    args.addTagOrWrap(new NBTLong(9007199254740993L));
    reply.setTag("with", args);
    var click = new NBTCompound();
    click.setTag("action", new NBTString("suggest_command"));
    click.setTag("command", new NBTString("/time query day"));
    reply.setTag("click_event", click);
    assertThat(SystemChatStyle.render(reply)).isSameAs(reply);
  }

  @Test
  void preservesThePluginsOuterColorAndStyledTeamName() {
    var team = new NBTCompound();
    team.setTag("text", new NBTString("Aqua team"));
    team.setTag("color", new NBTString("aqua"));
    var parts = NBTList.createCompoundList();
    parts.addTag(team);
    var notice = new NBTCompound();
    notice.setTag("text", new NBTString("Team: "));
    notice.setTag("color", new NBTString("yellow"));
    notice.setTag("extra", parts);
    assertThat(SystemChatStyle.render(notice)).isSameAs(notice);
  }

  @Test
  void removesOnlyTheServerMarkerAroundChannelSpeech() {
    var player = new NBTCompound();
    player.setTag("text", new NBTString("[G] Alice: hello"));
    player.setTag("color", new NBTString("green"));
    var message = new NBTCompound();
    message.setTag("translate", new NBTString(HouseStyle.CHANNEL_TRANSLATION));
    var parts = NBTList.createCompoundList();
    parts.addTag(player);
    message.setTag("extra", parts);
    assertThat(SystemChatStyle.render(message)).isSameAs(player);
  }
}
