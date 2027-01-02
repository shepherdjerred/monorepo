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
  void preservesNativeTranslationsInteractiveTextAndNumericArgumentsInsideOneFrame() {
    var reply = new NBTCompound();
    reply.setTag("translate", new NBTString("commands.time.query.timeline"));
    var args = NBTList.createCompoundList();
    args.addTagOrWrap(new NBTLong(9007199254740993L));
    reply.setTag("with", args);
    var click = new NBTCompound();
    click.setTag("action", new NBTString("suggest_command"));
    click.setTag("command", new NBTString("/time query day"));
    reply.setTag("click_event", click);
    var frame = (NBTCompound) SystemChatStyle.render(reply);
    assertThat(frame.getStringTagValueOrThrow("color")).isEqualTo("dark_gray");
    var parts = frame.getTagListOfTypeOrThrow("extra", NBTCompound.class);
    assertThat(parts.getTag(0).getStringTagValueOrThrow("text")).isEqualTo("Server");
    assertThat(parts.getTag(0).getStringTagValueOrThrow("color")).isEqualToIgnoringCase("#4DCCC4");
    var body = parts.getTag(2);
    assertThat(body.getStringTagValueOrThrow("color")).isEqualTo("gray");
    assertThat(body.getTagListOfTypeOrThrow("extra", NBTCompound.class).getTag(0)).isSameAs(reply);
    assertThat(SystemChatStyle.render(frame)).isSameAs(frame);
  }

  @Test
  void normalizesAPluginNoticesOuterColorAndKeepsItsStyledTeamName() {
    var team = new NBTCompound();
    team.setTag("text", new NBTString("Aqua team"));
    team.setTag("color", new NBTString("aqua"));
    var parts = NBTList.createCompoundList();
    parts.addTag(team);
    var notice = new NBTCompound();
    notice.setTag("text", new NBTString("Team: "));
    notice.setTag("color", new NBTString("yellow"));
    notice.setTag("extra", parts);
    var frame = (NBTCompound) SystemChatStyle.render(notice);
    var body = frame.getTagListOfTypeOrThrow("extra", NBTCompound.class).getTag(2);
    var normalized = body.getTagListOfTypeOrThrow("extra", NBTCompound.class).getTag(0);
    assertThat(normalized.getStringTagValueOrThrow("color")).isEqualTo("gray");
    assertThat(normalized.getTagListOfTypeOrThrow("extra", NBTCompound.class).getTag(0))
        .isEqualTo(team);
  }

  @Test
  void preservesIndentedRowsAndExplicitLabels() {
    for (var text : java.util.List.of(" - details", "[Guild] Alert")) {
      var row = new NBTCompound();
      row.setTag("text", new NBTString(text));
      assertThat(SystemChatStyle.render(row)).isSameAs(row);
    }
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
