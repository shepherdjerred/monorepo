package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.IdentityService;
import com.shepherdjerred.thestorm.chat.app.IdentityStore;
import com.shepherdjerred.thestorm.chat.domain.ChannelAccess;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatCopy;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.chat.domain.ChatProfile;
import com.shepherdjerred.thestorm.chat.domain.Identity;
import com.shepherdjerred.thestorm.chat.domain.ProfileError;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiFunction;
import java.util.function.Predicate;

/**
 * Binds chat's preferences to the shared settings registry: the focused channel, each channel's
 * visibility and the private-message switches. Values change through {@link ChatService} and {@link
 * IdentityService}, the same services {@code /channels}, {@code /g} and {@code /msgtoggle} use.
 */
public final class ChatSettings {

  private final ModuleContext context;
  private final ChatService chat;
  private final IdentityService identities;

  private ChatSettings(ModuleContext context, ChatService chat, IdentityService identities) {
    this.context = context;
    this.chat = chat;
    this.identities = identities;
  }

  /** Registers every chat key with {@code registry}. */
  public static void bind(
      ModuleContext context,
      ChatService chat,
      IdentityService identities,
      SettingsRegistry registry) {
    new ChatSettings(context, chat, identities).bind(registry, chat.defaultFocus());
  }

  private void bind(SettingsRegistry registry, ChannelKey defaultFocus) {
    registry.requireDefault("chat.focus", SettingValue.choice(defaultFocus.id()));
    registry.bind(
        "chat.focus", SettingBinding.of(this::readFocus, this::writeFocus, this::offersFocus));
    for (var channel : ChannelKey.values()) {
      registry.bind(
          "chat.channel." + channel.id(),
          SettingBinding.of(
              player -> readChannel(player, channel),
              (player, value) -> writeChannel(player, channel, SettingBinding.on(value))));
    }
    identity(
        registry,
        new Toggle("chat.messages", "msgtoggle", ManagedGameplay.IDENTITY),
        Identity::messages,
        Identity::withMessages);
    identity(
        registry,
        new Toggle("chat.replies", "rtoggle", ManagedGameplay.IDENTITY),
        Identity::replies,
        Identity::withReplies);
    identity(
        registry,
        new Toggle("chat.social_spy", "socialspy", ManagedGameplay.STAFF),
        Identity::socialSpy,
        Identity::withSocialSpy);
  }

  private CompletableFuture<SettingState> readFocus(UUID player) {
    if (!chat.ready()) {
      return SettingBinding.unavailable(ChatCopy.settingsLoading());
    }
    return SettingBinding.available(SettingValue.choice(chat.profile(player).focus().id()));
  }

  private boolean offersFocus(UUID player, String choice) {
    var online = context.plugin().getServer().getPlayer(player);
    var channel = ChannelKey.fromId(choice).orElseThrow();
    return online != null && chat.access(Speakers.of(online), channel) == ChannelAccess.GRANTED;
  }

  private CompletableFuture<Result<SettingValue, String>> writeFocus(
      UUID player, SettingValue value) {
    if (!chat.ready()) {
      return SettingBinding.refused(ChatCopy.settingsLoading());
    }
    var online = context.plugin().getServer().getPlayer(player);
    if (online == null) {
      return SettingBinding.refused(ChatCopy.settingsFocusOnline());
    }
    var channel =
        ChannelKey.fromId(SettingBinding.choice(value).toLowerCase(Locale.ROOT)).orElseThrow();
    return switch (chat.focus(Speakers.of(online), channel)) {
      case Result.Ok<ChatProfile, ChatDenial> _ -> SettingBinding.saved(value);
      case Result.Err<ChatProfile, ChatDenial>(var denial) ->
          SettingBinding.refused(Feedback.describe(denial));
    };
  }

  private CompletableFuture<SettingState> readChannel(UUID player, ChannelKey channel) {
    if (!chat.ready()) {
      return SettingBinding.unavailable(ChatCopy.settingsLoading());
    }
    return SettingBinding.available(SettingValue.of(chat.profile(player).receives(channel)));
  }

  private CompletableFuture<Result<SettingValue, String>> writeChannel(
      UUID player, ChannelKey channel, boolean shown) {
    if (!chat.ready()) {
      return SettingBinding.refused(ChatCopy.settingsLoading());
    }
    var result = shown ? chat.show(player, channel) : chat.hide(player, channel);
    return switch (result) {
      case Result.Ok<ChatProfile, ProfileError> _ -> SettingBinding.saved(SettingValue.of(shown));
      case Result.Err<ChatProfile, ProfileError>(var error) ->
          error == ProfileError.ALREADY_HIDDEN || error == ProfileError.NOT_HIDDEN
              ? SettingBinding.saved(SettingValue.of(shown))
              : SettingBinding.refused(Feedback.describe(error));
    };
  }

  /**
   * One identity switch.
   *
   * @param key the setting key
   * @param command the command that also toggles it, recorded in the identity audit
   * @param gate the rollout flag that must be on for the player
   */
  private record Toggle(String key, String command, String gate) {}

  private void identity(
      SettingsRegistry registry,
      Toggle toggle,
      Predicate<Identity> read,
      BiFunction<Identity, Boolean, Identity> write) {
    registry.bind(
        toggle.key(),
        SettingBinding.of(
            player ->
                gate(toggle, player)
                    .thenApply(enabled -> {
                      if (!enabled) {
                        return new SettingState.Unavailable(ChatCopy.settingsNotEnabled());
                      }
                      if (!identities.ready()) {
                        return new SettingState.Unavailable(ChatCopy.settingsLoading());
                      }
                      return new SettingState.Available(
                          SettingValue.of(read.test(identities.identity(player))));
                    }),
            (player, value) ->
                gate(toggle, player)
                    .thenCompose(enabled -> {
                      if (!enabled) {
                        return SettingBinding.refused(ChatCopy.settingsNotEnabled());
                      }
                      var on = SettingBinding.on(value);
                      return identities
                          .change(
                              player,
                              identity -> write.apply(identity, on),
                              new IdentityStore.Audit(
                                  player, context.time().instant(), toggle.command()))
                          .thenApply(saved ->
                              Result.<SettingValue, String>ok(SettingValue.of(read.test(saved))));
                    })));
  }

  private CompletableFuture<Boolean> gate(Toggle toggle, UUID player) {
    var online = context.plugin().getServer().getPlayer(player);
    if (online != null && !online.hasPermission("thestorm.essentials." + toggle.command())) {
      return CompletableFuture.completedFuture(false);
    }
    return context
        .services()
        .require(ManagedGameplay.class)
        .enabled(toggle.gate(), player)
        .thenApply(Boolean.TRUE::equals);
  }
}
