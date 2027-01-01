package com.shepherdjerred.thestorm.mail.adapter.paper;

import static com.shepherdjerred.thestorm.mail.adapter.paper.MailCommandsTest.await;
import static com.shepherdjerred.thestorm.mail.adapter.paper.MailCommandsTest.source;
import static com.shepherdjerred.thestorm.mail.adapter.paper.MailCommandsTest.testContext;
import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqItemRestorations;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqMail;
import com.shepherdjerred.thestorm.mail.app.Mail;
import com.shepherdjerred.thestorm.mail.app.MailItem;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class RestoreCommandsTest {
  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private final KnownPlayer offline = new KnownPlayer(randomUUID(), "Bea", NOW);

  @TempDir Path directory;
  private ServerMock server;
  private StormDatabase database;
  private ModuleContext context;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    database = StormDatabase.open(directory.resolve("mail.db"));
    database.migrate("mail", getClass().getClassLoader());
    var services = new Services();
    services.provide(SealedWorlds.class, new SealedWorlds());
    services.provide(
        PlayerDirectory.class,
        new PlayerDirectory() {
          @Override
          public CompletableFuture<Optional<KnownPlayer>> byId(UUID id) {
            return CompletableFuture.completedFuture(
                Optional.of(offline).filter(player -> player.uuid().equals(id)));
          }

          @Override
          public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
            return CompletableFuture.completedFuture(
                Optional.of(offline).filter(player -> player.lastName().equalsIgnoreCase(name)));
          }
        });
    context = testContext(MockBukkit.createMockPlugin(), database, services, directory);
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void restorationRequiresStaffAndAnExplicitReason() {
    var dispatcher = restorationDispatcher();
    var node = dispatcher.getRoot().getChild("mailrestore");
    var viewer = server.addPlayer("Viewer");
    var staff = server.addPlayer("Mod");
    staff.setOp(true);

    assertThat(node.canUse(source(viewer))).isFalse();
    assertThat(node.canUse(source(server.getConsoleSender()))).isFalse();
    assertThat(node.canUse(source(staff))).isTrue();
    assertThatThrownBy(() -> dispatcher.execute("mailrestore Viewer ticket-42", source(staff)))
        .isInstanceOf(CommandSyntaxException.class);
  }

  @Test
  void staffRestoreToAKnownOfflinePlayerByNameAndRetryById() throws Exception {
    var recipient = offline.uuid();
    var staff = server.addPlayer("Mod");
    staff.setOp(true);
    var sword = ItemStack.of(Material.DIAMOND_SWORD);
    sword.editMeta(
        Damageable.class,
        meta -> {
          meta.customName(Component.text("Harbor Sentinel"));
          meta.setDamage(648);
        });
    staff.getInventory().setItemInMainHand(sword);
    var dispatcher = restorationDispatcher();

    dispatcher.execute("mailrestore Bea case-42 Damaged sword", source(staff));
    assertThat(await(staff, 1)).containsExactly("Queued a replacement for Bea (key case-42).");
    dispatcher.execute("mailrestore " + recipient + " case-42 Damaged sword", source(staff));
    assertThat(await(staff, 1)).containsExactly("Restoration case-42 is already queued.");
    dispatcher.execute("mailrestore Nobody case-43 Damaged sword", source(staff));
    assertThat(await(staff, 1)).containsExactly("That player has never joined The Storm.");
    var mail = new JooqMail(database);
    var messages = await(mail.list(recipient));
    assertThat(messages).extracting(Mail.Summary::title).containsExactly("Staff item restoration");
    var messageId = messages.getFirst().id();
    var token = randomUUID();
    assertThat(await(mail.reserve(new Mail.Claim(messageId, recipient, "replacement", 1, token))))
        .isEqualTo(
            Result.ok(
                new Mail.Batch(
                    token, messageId, recipient, List.of(new MailItem(sword.serializeAsBytes())))));
    assertThat(staff.getInventory().getItemInMainHand()).isEqualTo(sword);
  }

  private CommandDispatcher<CommandSourceStack> restorationDispatcher() {
    var restore =
        new RestoreCommands(context, new JooqItemRestorations(database, new MailNotices()));
    restore.registerPermission();
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(restore.node());
    return dispatcher;
  }
}
