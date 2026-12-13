package com.shepherdjerred.thestorm.chat.app;

import com.shepherdjerred.thestorm.chat.domain.AcceptedMessage;
import com.shepherdjerred.thestorm.chat.domain.ChannelAccess;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatAttempt;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.chat.domain.ChatFacts;
import com.shepherdjerred.thestorm.chat.domain.ChatFormat;
import com.shepherdjerred.thestorm.chat.domain.ChatProfile;
import com.shepherdjerred.thestorm.chat.domain.ChatText;
import com.shepherdjerred.thestorm.chat.domain.LineTemplate;
import com.shepherdjerred.thestorm.chat.domain.MessageValidator;
import com.shepherdjerred.thestorm.chat.domain.Mute;
import com.shepherdjerred.thestorm.chat.domain.ProfileError;
import com.shepherdjerred.thestorm.chat.domain.RecentMessage;
import com.shepherdjerred.thestorm.chat.domain.Routing;
import com.shepherdjerred.thestorm.chat.domain.Speaker;
import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Duration;
import java.time.InstantSource;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;

/**
 * Chat's use cases. State lives in memory so the async chat thread never waits on storage; every
 * change is written through to {@link ChatStore} in order. Thread-safe.
 */
public final class ChatService {

  private final ChatConfig config;
  private final ChatStore store;
  private final InstantSource time;
  private final ChatExtensions extensions;
  private final MessageValidator validator;
  private final Map<ChannelKey, LineTemplate> templates = new EnumMap<>(ChannelKey.class);
  private final LineTemplate emoteTemplate;
  private final LineTemplate privateTemplate;
  private final LineTemplate externalTemplate;
  private final Map<UUID, ChatProfile> profiles = new ConcurrentHashMap<>();
  private final Map<UUID, ChatProfile> storedProfiles = new ConcurrentHashMap<>();
  private final Map<UUID, Mute> mutes = new ConcurrentHashMap<>();
  private final Map<UUID, Integer> resettingMutes = new ConcurrentHashMap<>();
  private final Map<UUID, RecentMessage> recent = new ConcurrentHashMap<>();
  private final Map<UUID, Correspondent> lastCorrespondent = new ConcurrentHashMap<>();
  private volatile boolean ready;
  private java.util.function.Function<UUID, com.shepherdjerred.thestorm.chat.domain.Identity>
      identities = player -> com.shepherdjerred.thestorm.chat.domain.Identity.fresh();
  private java.util.function.Function<UUID, com.shepherdjerred.thestorm.chat.domain.Identity>
      storedIdentities = player -> com.shepherdjerred.thestorm.chat.domain.Identity.fresh();

  public ChatService(
      ChatConfig config, ChatStore store, InstantSource time, ChatExtensions extensions) {
    this.config = config;
    this.store = store;
    this.time = time;
    this.extensions = extensions;
    this.validator = MessageValidator.standard(config.filter());
    for (var channel : ChannelKey.values()) {
      templates.put(channel, config.channels().template(channel));
    }
    this.emoteTemplate = config.emoteTemplate();
    this.privateTemplate = config.privateTemplate();
    this.externalTemplate = config.externalTemplate();
  }

  /** Loads stored state before chat accepts messages or commands. */
  public CompletableFuture<Void> load() {
    return store
        .loadAll(time.instant(), config.defaultChannelKey())
        .thenAccept(snapshot -> {
          snapshot.profiles().forEach(profiles::putIfAbsent);
          snapshot.profiles().forEach(storedProfiles::putIfAbsent);
          snapshot.mutes().forEach(mutes::putIfAbsent);
          ready = true;
        });
  }

  /** Evicts an account after its durable chat state has been erased. */
  public void forget(UUID player) {
    profiles.remove(player);
    storedProfiles.remove(player);
    mutes.remove(player);
    recent.remove(player);
    lastCorrespondent.remove(player);
  }

  /** Whether stored mutes, ignores and channel preferences are ready for use. */
  public boolean ready() {
    return ready;
  }

  /** Whether a live mute can be sampled without racing an account reset. */
  public boolean standingReady(UUID player) {
    return ready && !resettingMutes.containsKey(player);
  }

  /** Keeps a reset player's standing unavailable until storage and cache have both been cleared. */
  public CompletableFuture<Void> resetPlayer(
      UUID player, java.util.function.Supplier<CompletableFuture<Void>> reset) {
    resettingMutes.merge(player, 1, Integer::sum);
    try {
      return reset
          .get()
          .thenRun(() -> forget(player))
          .whenComplete((ignored, failure) -> finishReset(player));
    } catch (RuntimeException failure) {
      finishReset(player);
      throw failure;
    }
  }

  private void finishReset(UUID player) {
    resettingMutes.computeIfPresent(player, (ignored, count) -> count == 1 ? null : count - 1);
  }

  public void identities(
      java.util.function.Function<UUID, com.shepherdjerred.thestorm.chat.domain.Identity>
          provider) {
    identities = provider;
  }

  /** Stored preferences are used for offline mail recipients after their rollout is checked. */
  public void storedIdentities(
      java.util.function.Function<UUID, com.shepherdjerred.thestorm.chat.domain.Identity>
          provider) {
    storedIdentities = provider;
  }

  public Result<String, String> letter(MessagingPolicy.Attempt attempt) {
    if (!ready) return Result.err("Chat state is loading.");
    if (attempt.sender().equals(attempt.recipient()))
      return Result.err("You cannot mail yourself.");
    if (attempt.text().codePointCount(0, attempt.text().length()) > attempt.policy().maxLength())
      return Result.err(
          "Your letter is longer than " + attempt.policy().maxLength() + " characters.");
    if ((attempt.policy().recipientIdentityEnabled()
            && !storedIdentities.apply(attempt.recipient()).messages())
        || profile(attempt.recipient()).ignores(attempt.sender()))
      return Result.err("That player cannot receive this letter.");
    return accept(
        new Speaker(attempt.sender(), attempt.realName(), attempt.staff(), attempt.bypass()),
        attempt.text());
  }

  /**
   * Checks a letter to several players: the mute, blank and repeat rules run once for the author
   * and the text, while ignores and identity preferences are checked for each addressee. Nothing is
   * recorded as the author's last message unless somebody can receive the letter.
   */
  public Result<MessagingPolicy.BatchVerdict, String> letterToMany(
      MessagingPolicy.BatchAttempt attempt) {
    if (!ready) return Result.err("Chat state is loading.");
    var author = attempt.author();
    if (attempt.text().codePointCount(0, attempt.text().length()) > attempt.maxLength())
      return Result.err("Your letter is longer than " + attempt.maxLength() + " characters.");
    var deliverable = new java.util.ArrayList<UUID>();
    var refused = new java.util.ArrayList<UUID>();
    for (var addressee : attempt.addressees()) {
      if (addressee.id().equals(author.id())) continue;
      (canReceive(author.id(), addressee) ? deliverable : refused).add(addressee.id());
    }
    var speaker = new Speaker(author.id(), author.realName(), author.staff(), author.bypass());
    return switch (accept(speaker, attempt.text(), !deliverable.isEmpty())) {
      case Result.Err<String, String>(var error) -> Result.err(error);
      case Result.Ok<String, String>(var text) ->
          Result.ok(new MessagingPolicy.BatchVerdict(text, deliverable, refused));
    };
  }

  private boolean canReceive(UUID sender, MessagingPolicy.Addressee addressee) {
    return !(addressee.identityEnabled() && !storedIdentities.apply(addressee.id()).messages())
        && !profile(addressee.id()).ignores(sender);
  }

  /** Runs the sender's mute, blank and repeat rules once and, when they pass, records the text. */
  private Result<String, String> accept(Speaker sender, String text) {
    return accept(sender, text, true);
  }

  private Result<String, String> accept(Speaker sender, String text, boolean record) {
    var rules =
        new MessageValidator(
            List.of(
                new com.shepherdjerred.thestorm.chat.domain.MessageRules.MuteRule(),
                new com.shepherdjerred.thestorm.chat.domain.MessageRules.BlankRule(),
                new com.shepherdjerred.thestorm.chat.domain.MessageRules.RepeatRule(
                    config.filter().repeatCooldown())),
            config.filter().maxCapsWords());
    var now = time.instant();
    var outcome = new AtomicReference<Result<String, String>>();
    recent.compute(
        sender.id(),
        (id, previous) -> {
          var checked =
              rules.validate(
                  new ChatAttempt(sender, text, now), new ChatFacts(mutes.get(id), previous));
          return switch (checked) {
            case Result.Ok<AcceptedMessage, List<ChatDenial>>(var accepted) -> {
              outcome.set(Result.ok(accepted.text()));
              yield record ? RecentMessage.of(accepted.text(), now) : previous;
            }
            case Result.Err<AcceptedMessage, List<ChatDenial>>(var denials) -> {
              outcome.set(Result.err(letterDenial(denials.getFirst())));
              yield previous;
            }
          };
        });
    return outcome.get();
  }

  /** {@code player}'s preferences. */
  private static String letterDenial(ChatDenial denial) {
    return switch (denial) {
      case ChatDenial.Blank() -> "Write some text for your letter.";
      case ChatDenial.TooLong(var max) -> "Your letter is longer than " + max + " characters.";
      case ChatDenial.Repeated(var remaining) ->
          "Wait " + remaining.toSeconds() + " seconds before repeating that letter.";
      case ChatDenial.Muted(var remaining, var reason) ->
          "You are muted for " + remaining.toSeconds() + " seconds: " + reason;
      case ChatDenial.Undeliverable(), ChatDenial.NoAccess _, ChatDenial.ToSelf() ->
          "That letter cannot be delivered.";
    };
  }

  public void letterDelivered(UUID sender, String text) {
    var delivered = RecentMessage.of(text, time.instant());
    recent.computeIfPresent(
        sender,
        (id, previous) ->
            previous.normalized().equals(delivered.normalized()) ? delivered : previous);
  }

  /** The channel a new player talks in. */
  public ChannelKey defaultFocus() {
    return config.defaultChannelKey();
  }

  /** {@code player}'s preferences. */
  public ChatProfile profile(UUID player) {
    var profile = profiles.get(player);
    return profile != null ? profile : ChatProfile.fresh(config.defaultChannelKey());
  }

  /** Whether {@code speaker} may talk in {@code channel} now. */
  public ChannelAccess access(Speaker speaker, ChannelKey channel) {
    return resolve(speaker, channel).access();
  }

  /** Every channel with {@code speaker}'s standing in it, for {@code /channels}. */
  public List<ChannelStatus> channels(Speaker speaker) {
    var profile = profile(speaker.id());
    return Arrays.stream(ChannelKey.values())
        .map(channel ->
            new ChannelStatus(
                channel,
                access(speaker, channel),
                profile.focus() == channel,
                !profile.receives(channel)))
        .toList();
  }

  /**
   * Makes {@code channel} where {@code speaker}'s plain chat goes. Team and dead chat cannot be
   * focused (see {@link ChannelKey#focusable}); asking is a wiring bug.
   */
  public Result<ChatProfile, ChatDenial> focus(Speaker speaker, ChannelKey channel) {
    if (!channel.focusable()) {
      throw new IllegalArgumentException(channel + " chat cannot be focused");
    }
    var access = access(speaker, channel);
    if (access != ChannelAccess.GRANTED) {
      return Result.err(new ChatDenial.NoAccess(channel, access));
    }
    return update(
        speaker.id(), profile -> Result.<ChatProfile, ChatDenial>ok(profile.focusOn(channel)));
  }

  /** Stops {@code player} receiving {@code channel}. */
  public Result<ChatProfile, ProfileError> hide(UUID player, ChannelKey channel) {
    return update(player, profile -> profile.hide(channel));
  }

  /** Lets {@code player} receive {@code channel} again. */
  public Result<ChatProfile, ProfileError> show(UUID player, ChannelKey channel) {
    return update(player, profile -> profile.show(channel));
  }

  /** The last channel preferences that storage committed. */
  public ChatProfile storedProfile(UUID player) {
    return storedProfiles.getOrDefault(player, ChatProfile.fresh(config.defaultChannelKey()));
  }

  /**
   * Sets the absolute visibility value and waits for persistence, including retries of a failed
   * save.
   */
  public CompletableFuture<Void> setChannelVisibility(
      UUID player, ChannelKey channel, boolean shown) {
    return updateProfile(
            player,
            current -> {
              var next = shown ? current.show(channel) : current.hide(channel);
              return Result.<ChatProfile, ProfileError>ok(
                  next instanceof Result.Ok<ChatProfile, ProfileError>(var profile)
                      ? profile
                      : current);
            })
        .saved();
  }

  /** {@code player} stops receiving messages from {@code target}. */
  public Result<ChatProfile, ProfileError> ignore(UUID player, ChatProfile.IgnoreTarget target) {
    return update(player, profile -> profile.ignore(player, target));
  }

  /** {@code player} receives messages from {@code target} again. */
  public Result<ChatProfile, ProfileError> unignore(UUID player, UUID target) {
    return update(player, profile -> profile.unignore(target));
  }

  /** Mutes {@code player} for {@code length} from now, replacing any earlier mute. */
  public Mute mute(UUID player, Duration length, String reason, String issuer) {
    var mute = Mute.starting(time.instant(), length, reason, issuer);
    mutes.compute(
        player,
        (id, previous) -> {
          store.saveMute(id, mute);
          return mute;
        });
    return mute;
  }

  /** Lifts {@code player}'s mute. Returns whether they were muted. */
  public boolean unmute(UUID player) {
    var wasMuted = activeMute(player).isPresent();
    var removed = mutes.remove(player);
    if (removed != null) {
      store.deleteMute(player);
    }
    return wasMuted;
  }

  /** Lifts only the mute issued for this evidence, preserving any later staff action. */
  public boolean unmute(UUID player, String issuer, UUID evidence) {
    return activeMute(player)
            .filter(mute ->
                mute.issuer().equals(issuer) && mute.reason().endsWith(" evidence " + evidence))
            .isPresent()
        && unmute(player);
  }

  /** {@code player}'s mute, if it has not ended. */
  public Optional<Mute> activeMute(UUID player) {
    return Optional.ofNullable(mutes.get(player)).filter(mute -> mute.activeAt(time.instant()));
  }

  /** Expiry of an active mute, exposed without leaking the chat domain type. */
  public Optional<java.time.Instant> activeMuteExpiry(UUID player) {
    return activeMute(player).map(Mute::until);
  }

  /**
   * Checks a channel message against the rules. On success it is remembered for the repeat limit
   * and returned ready to deliver; otherwise every reason it was refused is returned.
   */
  public Result<OutgoingLine, List<ChatDenial>> prepare(
      Speaker speaker, ChannelKey channel, String rawText) {
    return prepareLine(speaker, channel, rawText, Style.PLAIN);
  }

  /**
   * Where a player's line goes once the registered routers have had their say: the channel and text
   * of the first router that redirects it, or {@code chosen} and {@code rawText} unchanged.
   *
   * @param command whether a one-shot command named {@code chosen}; plain chat when false
   */
  public ChannelRouter.Routed route(
      UUID speaker, ChannelKey chosen, String rawText, boolean command) {
    var channel = ChatChannel.of(chosen);
    return extensions
        .route(new ChannelRouter.Request(speaker, channel, rawText, command))
        .orElseGet(() -> new ChannelRouter.Routed(channel, rawText));
  }

  /** NPC replies share mutes, filters and repeat limits with ordinary Global messages. */
  public String audience(UUID speaker, ChannelKey chosen, String text, boolean command) {
    var routed = route(speaker, chosen, text, command);
    var resolution =
        resolve(new Speaker(speaker, "audience", false, false), routed.channel().key());
    var members = resolution.members().stream().map(UUID::toString).sorted().toList();
    return routed.channel().key().id()
        + (members.isEmpty()
            ? ""
            : ":"
                + UUID.nameUUIDFromBytes(
                    String.join(":", members).getBytes(java.nio.charset.StandardCharsets.UTF_8)));
  }

  /**
   * Checks an NPC's line against the rules a player's line passes: mutes, filters, repeat limits
   * and channel access, a membership channel through its registered membership. NPCs are never
   * staff and never bypass the filters. Its audience is the deliverer's concern.
   */
  public Result<OutgoingLine, List<ChatDenial>> prepareNpc(NpcChat.Line line) {
    return prepareLine(
        new Speaker(line.id(), line.name(), false, false),
        line.channel().key(),
        line.text(),
        new Style(false, Optional.of(line.prefix())));
  }

  /** Checks a {@code /me} action, which goes to the speaker's focused channel. */
  public Result<OutgoingLine, List<ChatDenial>> prepareEmote(Speaker speaker, String rawAction) {
    return prepareLine(speaker, profile(speaker.id()).focus(), rawAction, Style.EMOTE);
  }

  /**
   * {@code line} was delivered: every registered tap hears it. Emotes are actions, not lines, and
   * are not tapped.
   */
  public void delivered(OutgoingLine line) {
    if (line.emote()) {
      return;
    }
    extensions.heard(
        new ChatTap.Heard(
            line.speaker().id(),
            line.byNpc(),
            ChatChannel.of(line.channel()),
            line.text(),
            line.at()));
  }

  /**
   * Checks a private message. It follows the same rules as channel chat; a recipient who ignores
   * the sender makes it {@link ChatDenial.Undeliverable}, without saying why. On success both
   * players can {@code /r} each other.
   */
  public Result<PrivateLine, List<ChatDenial>> preparePrivate(
      Speaker sender, Correspondent recipient, String rawText) {
    if (!identities.apply(recipient.id()).messages())
      return Result.err(List.of(new ChatDenial.Undeliverable()));
    if (recipient.id().equals(sender.id())) {
      return Result.err(List.of(new ChatDenial.ToSelf()));
    }
    var now = time.instant();
    var outcome = new AtomicReference<Result<PrivateLine, List<ChatDenial>>>();
    recent.compute(
        sender.id(),
        (id, previous) -> {
          var checked =
              validator.validate(
                  new ChatAttempt(sender, rawText, now), new ChatFacts(mutes.get(id), previous));
          return switch (checked) {
            case Result.Err<AcceptedMessage, List<ChatDenial>>(var denials) -> {
              outcome.set(Result.err(denials));
              yield previous;
            }
            case Result.Ok<AcceptedMessage, List<ChatDenial>>(var message) -> {
              if (profile(recipient.id()).blocks(id, sender.staff())) {
                outcome.set(Result.err(List.of(new ChatDenial.Undeliverable())));
                yield previous;
              }
              if (identities.apply(id).replies()) lastCorrespondent.put(id, recipient);
              if (identities.apply(recipient.id()).replies())
                lastCorrespondent.put(recipient.id(), new Correspondent(id, sender.name()));
              outcome.set(Result.ok(new PrivateLine(sender, recipient, message)));
              yield RecentMessage.of(message.text(), now);
            }
          };
        });
    return outcome.get();
  }

  /** Who {@code player} last messaged or was messaged by this session, for {@code /r}. */
  public Optional<Correspondent> replyTarget(UUID player) {
    if (!identities.apply(player).replies()) return Optional.empty();
    return Optional.ofNullable(lastCorrespondent.get(player));
  }

  /** What to tell a player whose shouting was lowercased. */
  public String capsNotice() {
    return config.capsNotice();
  }

  /**
   * How a line is shown.
   *
   * @param emote whether it is a {@code /me} action
   * @param npc an NPC's own trusted prefix; empty for a player
   */
  private record Style(boolean emote, Optional<String> npc) {

    static final Style PLAIN = new Style(false, Optional.empty());
    static final Style EMOTE = new Style(true, Optional.empty());
  }

  private Result<OutgoingLine, List<ChatDenial>> prepareLine(
      Speaker speaker, ChannelKey channel, String rawText, Style style) {
    var resolution = resolve(speaker, channel);
    if (resolution.access() != ChannelAccess.GRANTED) {
      return Result.err(List.of(new ChatDenial.NoAccess(channel, resolution.access())));
    }
    var now = time.instant();
    var outcome = new AtomicReference<Result<OutgoingLine, List<ChatDenial>>>();
    recent.compute(
        speaker.id(),
        (id, previous) -> {
          var checked =
              validator.validate(
                  new ChatAttempt(speaker, rawText, now), new ChatFacts(mutes.get(id), previous));
          return switch (checked) {
            case Result.Err<AcceptedMessage, List<ChatDenial>>(var denials) -> {
              outcome.set(Result.err(denials));
              yield previous;
            }
            case Result.Ok<AcceptedMessage, List<ChatDenial>>(var message) -> {
              outcome.set(
                  Result.ok(
                      new OutgoingLine(
                          channel,
                          speaker,
                          message,
                          resolution.members(),
                          style.emote(),
                          style.npc(),
                          Optional.empty())));
              yield RecentMessage.of(message.text(), now);
            }
          };
        });
    return outcome.get();
  }

  /** Whether {@code viewer} receives {@code line}. */
  public boolean receives(OutgoingLine line, UUID viewer, boolean viewerIsStaff) {
    return Routing.receives(
        line.channel(),
        line.speaker(),
        new Routing.Viewer(viewer, viewerIsStaff, profile(viewer)),
        line.members());
  }

  /** Whether {@code viewer} receives relayed Global lines. */
  public boolean receivesExternal(UUID viewer, boolean viewerIsStaff) {
    return Routing.receivesExternal(new Routing.Viewer(viewer, viewerIsStaff, profile(viewer)));
  }

  /** {@code line} as MiniMessage in its channel's format, or the emote format for {@code /me}. */
  public String render(OutgoingLine line) {
    return render(line, Optional.empty());
  }

  /** {@code line} as MiniMessage with the speaker's name in {@code nameColor}, if given. */
  public String render(OutgoingLine line, Optional<String> nameColor) {
    var prefix = line.npc().orElseGet(() -> extensions.prefix(line.speaker().id()));
    var name =
        identities.apply(line.speaker().id()).nickname().orElseGet(() -> line.speaker().name());
    if (line.emote()) {
      return ChatFormat.emoteLine(
          emoteTemplate,
          line.channel(),
          new ChatFormat.Speech(prefix, name, line.text()),
          nameColor);
    }
    return ChatFormat.channelLine(
        template(line.channel()), new ChatFormat.Speech(prefix, name, line.text()), nameColor);
  }

  /**
   * The colour of {@code line}'s speaker's name as {@code viewer} sees it, if any module sets it.
   */
  public Optional<String> nameColor(OutgoingLine line, UUID viewer) {
    return extensions.nameColor(line.speaker().id(), viewer);
  }

  /** {@code line} as MiniMessage in the private message format. */
  public String renderPrivate(PrivateLine line) {
    return ChatFormat.privateLine(
        privateTemplate,
        identities.apply(line.sender().id()).nickname().orElseGet(() -> line.sender().name()),
        identities.apply(line.recipient().id()).nickname().orElseGet(() -> line.recipient().name()),
        line.message().text());
  }

  public boolean socialSpy(UUID player) {
    return storedIdentities.apply(player).socialSpy();
  }

  /** A relayed line as MiniMessage; every value is cleaned and escaped. */
  public String renderExternal(String source, String author, String text) {
    return ChatFormat.externalLine(
        externalTemplate, ChatText.clean(source), ChatText.clean(author), ChatText.clean(text));
  }

  private LineTemplate template(ChannelKey channel) {
    var template = templates.get(channel);
    if (template == null) {
      throw new IllegalStateException("no format for " + channel);
    }
    return template;
  }

  private Resolution resolve(Speaker speaker, ChannelKey channel) {
    return switch (channel.reach()) {
      case EVERYONE -> Resolution.granted(Set.of());
      case STAFF ->
          speaker.staff()
              ? Resolution.granted(Set.of())
              : new Resolution(ChannelAccess.NO_PERMISSION, Set.of());
      case MEMBERS -> resolveMembers(speaker, channel);
    };
  }

  private Resolution resolveMembers(Speaker speaker, ChannelKey channel) {
    return extensions
        .membership(channel)
        .map(membership ->
            membership
                .members(speaker.id())
                .map(Resolution::granted)
                .orElseGet(() -> new Resolution(ChannelAccess.NOT_A_MEMBER, Set.of())))
        .orElseGet(() -> new Resolution(ChannelAccess.UNAVAILABLE, Set.of()));
  }

  private <E> Result<ChatProfile, E> update(
      UUID player, Function<ChatProfile, Result<ChatProfile, E>> change) {
    return updateProfile(player, change).result();
  }

  private record ProfileChange<E>(Result<ChatProfile, E> result, CompletableFuture<Void> saved) {}

  private <E> ProfileChange<E> updateProfile(
      UUID player, Function<ChatProfile, Result<ChatProfile, E>> change) {
    var outcome = new AtomicReference<ProfileChange<E>>();
    profiles.compute(
        player,
        (id, current) -> {
          var base = current != null ? current : ChatProfile.fresh(config.defaultChannelKey());
          var result = change.apply(base);
          return switch (result) {
            case Result.Ok<ChatProfile, E>(var next) -> {
              var saved = store.saveProfile(id, next).thenRun(() -> storedProfiles.put(id, next));
              outcome.set(new ProfileChange<>(result, saved));
              yield next;
            }
            case Result.Err<ChatProfile, E> _ -> {
              outcome.set(new ProfileChange<>(result, CompletableFuture.completedFuture(null)));
              yield base;
            }
          };
        });
    return outcome.get();
  }

  private record Resolution(ChannelAccess access, Set<UUID> members) {

    static Resolution granted(Set<UUID> members) {
      return new Resolution(ChannelAccess.GRANTED, members);
    }
  }
}
