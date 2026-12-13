package com.shepherdjerred.thestorm.discord.adapter.discord;

import com.shepherdjerred.thestorm.discord.app.DiscordCommand;
import com.shepherdjerred.thestorm.discord.app.DiscordReadCommands;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.HostPresenceService;
import com.shepherdjerred.thestorm.discord.app.Links;
import com.shepherdjerred.thestorm.discord.app.PublicLinks;
import com.shepherdjerred.thestorm.discord.domain.InboundMessage;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;
import net.dv8tion.jda.api.EmbedBuilder;
import net.dv8tion.jda.api.entities.Member;
import net.dv8tion.jda.api.entities.Message;
import net.dv8tion.jda.api.entities.channel.ChannelType;
import net.dv8tion.jda.api.events.interaction.command.SlashCommandInteractionEvent;
import net.dv8tion.jda.api.events.message.MessageDeleteEvent;
import net.dv8tion.jda.api.events.message.MessageReceivedEvent;
import net.dv8tion.jda.api.events.message.MessageUpdateEvent;
import net.dv8tion.jda.api.events.role.update.RoleUpdatePermissionsEvent;
import net.dv8tion.jda.api.events.role.update.RoleUpdatePositionEvent;
import net.dv8tion.jda.api.events.session.ReadyEvent;
import net.dv8tion.jda.api.hooks.ListenerAdapter;
import net.dv8tion.jda.api.interactions.InteractionHook;
import org.jspecify.annotations.Nullable;

/** Turns JDA events into relay calls. Runs on JDA's threads. */
final class JdaListener extends ListenerAdapter {

  private final JdaBridge bridge;
  private final DiscordRelay relay;
  private final Handlers handlers;
  private final long channelId;

  /**
   * What answers the commands besides the relay.
   *
   * @param commands the read-only commands
   * @param links account linking
   * @param hostPresence waking-hours host DM handler, if enabled
   */
  record Handlers(
      DiscordReadCommands commands,
      Links links,
      @Nullable HostPresenceService hostPresence,
      DiscordRoleMirror roles) {}

  JdaListener(JdaBridge bridge, DiscordRelay relay, Handlers handlers, long channelId) {
    this.bridge = bridge;
    this.relay = relay;
    this.handlers = handlers;
    this.channelId = channelId;
  }

  @Override
  public void onReady(ReadyEvent event) {
    bridge.ready(event.getJDA(), channelId, relay, handlers.roles());
  }

  @Override
  public void onRoleUpdatePermissions(RoleUpdatePermissionsEvent event) {
    handlers.roles().permissionsOrHierarchyChanged(event.getGuild());
  }

  @Override
  public void onRoleUpdatePosition(RoleUpdatePositionEvent event) {
    handlers.roles().permissionsOrHierarchyChanged(event.getGuild());
  }

  @Override
  public void onMessageReceived(MessageReceivedEvent event) {
    if (event.isFromType(ChannelType.PRIVATE)) {
      var message = event.getMessage();
      var host = handlers.hostPresence();
      if (host != null && !message.getAuthor().isBot() && !message.isWebhookMessage()) {
        host.onOwnerDm(
            message.getAuthor().getIdLong(),
            event.getChannel().getIdLong(),
            message.getIdLong(),
            message.getContentDisplay());
      }
      return;
    }
    if (event.getChannel().getIdLong() != channelId) {
      return;
    }
    receive(event.getMessage(), event.getMember());
  }

  @Override
  public void onMessageUpdate(MessageUpdateEvent event) {
    if (event.getChannel().getIdLong() == channelId) receive(event.getMessage(), event.getMember());
  }

  @Override
  public void onMessageDelete(MessageDeleteEvent event) {
    if (event.getChannel().getIdLong() == channelId)
      relay.onDiscordDelete(event.getChannel().getId(), event.getMessageId());
  }

  private void receive(Message message, @Nullable Member member) {
    var author =
        member != null ? member.getEffectiveName() : message.getAuthor().getEffectiveName();
    relay.onDiscordMessage(
        new InboundMessage(
            author,
            message.getContentDisplay(),
            message.getAuthor().isBot() || message.isWebhookMessage(),
            message.getAttachments().size(),
            message.getAuthor().getId(),
            message.getId(),
            message.getChannel().getId(),
            message.getAttachments().stream()
                .map(attachment -> attachment.getFileName() + " size=" + attachment.getSize())
                .toList(),
            message.getTimeEdited() == null ? "created" : message.getTimeEdited().toString()));
  }

  @Override
  public void onSlashCommandInteraction(SlashCommandInteractionEvent event) {
    switch (event.getName()) {
      case "list" -> {
        event.deferReply().queue();
        relay.listPlayers(reply -> publicReply(event, reply));
      }
      case "status" -> {
        event.deferReply().queue();
        relay.status(reply -> publicReply(event, reply));
      }
      case "link" -> link(event);
      case "unlink" -> unlink(event);
      case "baltop" -> inChannel(event, reply -> handlers.commands().baltop(reply));
      case "map" ->
          inChannel(
              event,
              reply ->
                  handlers.commands().map(option(event, "player"), option(event, "town"), reply));
      case "player" ->
          inChannelWithHook(event, hook -> profile(hook, option(event, "name").orElseThrow()));
      case "towns" ->
          inChannel(
              event,
              reply ->
                  handlers
                      .commands()
                      .towns(
                          event.getOption("page", 1, option -> option.getAsInt()),
                          Optional.ofNullable(
                              event.getOption("name", option -> option.getAsString())),
                          reply));
      default -> relay.command(event.getName()).ifPresent(command -> module(event, command));
    }
  }

  private static Optional<String> option(SlashCommandInteractionEvent event, String name) {
    return Optional.ofNullable(event.getOption(name, value -> value.getAsString()));
  }

  private void profile(InteractionHook hook, String name) {
    var _ =
        handlers
            .commands()
            .profile(name)
            .whenComplete((player, failure) -> {
              if (relay.isStopping()) {
                bridge.editReply(hook, relay.stopMessage());
              } else if (failure != null) {
                bridge.logCommandFailure("reading the Discord player profile", failure);
                bridge.editReply(hook, "Could not read player profiles right now.");
              } else if (player.isEmpty()) {
                bridge.editReply(hook, "That player hasn't joined The Storm.");
              } else {
                var known = player.orElseThrow();
                var embed =
                    new EmbedBuilder()
                        .setTitle(
                            known.lastName() + " · Storm Stats", PublicLinks.profile(known.uuid()))
                        .setDescription(
                            "[Find on LiveMap](" + PublicLinks.playerOnMap(known.lastName()) + ")")
                        .build();
                hook.editOriginalEmbeds(embed)
                    .queue(
                        ignored -> {},
                        error -> bridge.logCommandFailure("editing Discord player profile", error));
              }
            });
  }

  private static void publicReply(SlashCommandInteractionEvent event, String reply) {
    JdaBridge.quietMessage(event.getHook().sendMessage(reply)).queue();
  }

  private void module(SlashCommandInteractionEvent event, DiscordCommand command) {
    var options = new HashMap<String, String>();
    event.getOptions().forEach(option -> options.put(option.getName(), option.getAsString()));
    var user = event.getUser().getIdLong();
    inChannel(event, reply -> relay.answer(command, Map.copyOf(options), user, reply));
  }

  /** Answers privately, in the linked channel only, with the sleep message once stopping. */
  private void inChannel(SlashCommandInteractionEvent event, Consumer<Consumer<String>> answer) {
    inChannelWithHook(
        event,
        hook ->
            answer.accept(
                text -> bridge.editReply(hook, relay.isStopping() ? relay.stopMessage() : text)));
  }

  private void inChannelWithHook(
      SlashCommandInteractionEvent event, Consumer<InteractionHook> answer) {
    if (!event.isFromGuild() || event.getChannel().getIdLong() != channelId) {
      event
          .reply("Use this command in The Storm's linked channel.")
          .setAllowedMentions(List.of())
          .setEphemeral(true)
          .queue();
      return;
    }
    event
        .deferReply(true)
        .queue(answer, error -> bridge.logCommandFailure("deferring Discord read command", error));
  }

  private void link(SlashCommandInteractionEvent event) {
    var links = handlers.links();
    var code = links.start(event.getUser().getIdLong());
    event
        .reply(
            "Type `/discord link "
                + code
                + "` in game on ts-mc.net within "
                + links.codeMinutes()
                + " minutes.")
        .setAllowedMentions(List.of())
        .setEphemeral(true)
        .queue();
  }

  private void unlink(SlashCommandInteractionEvent event) {
    event
        .deferReply(true)
        .queue(
            hook -> {
              var _ =
                  handlers
                      .links()
                      .unlinkDiscord(event.getUser().getIdLong())
                      .whenComplete(
                          (removed, failure) -> bridge.editReply(hook, unlinked(removed, failure)));
            },
            error -> bridge.logCommandFailure("deferring Discord unlink", error));
  }

  private static String unlinked(@Nullable Boolean removed, @Nullable Throwable failure) {
    if (failure != null || removed == null) {
      return "Could not unlink right now.";
    }
    return removed
        ? "Your Discord account is no longer linked."
        : "Your Discord account is not linked.";
  }
}
