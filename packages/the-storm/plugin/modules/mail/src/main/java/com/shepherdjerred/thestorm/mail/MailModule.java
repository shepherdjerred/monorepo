package com.shepherdjerred.thestorm.mail;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.updates.UpdateMailFeed;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqItemRestorations;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqMail;
import com.shepherdjerred.thestorm.mail.adapter.paper.MailCommands;
import com.shepherdjerred.thestorm.mail.adapter.paper.RestoreCommands;
import com.shepherdjerred.thestorm.mail.adapter.paper.UpdateMailListener;
import com.shepherdjerred.thestorm.mail.app.Mail;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;

/** Durable mail is available before modules publish player recovery entitlements. */
public final class MailModule implements StormModule {
  @Override
  public String id() {
    return "mail";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), MailModule.class.getClassLoader());
    var reset = new com.shepherdjerred.thestorm.mail.adapter.db.JooqPlayerReset(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), reset::reset);
    var notices = new MailNotices();
    context.services().provide(MailNotices.class, notices);
    var mail = new JooqMail(context.database(), notices);
    context.services().provide(Mail.class, mail);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.item.ItemReturns.class,
            (operation, player, title, items) ->
                mail.postOnce(
                    new Mail.Message(
                        operation,
                        player,
                        title,
                        java.util.Map.of(
                            "return",
                            items.stream()
                                .map(com.shepherdjerred.thestorm.mail.app.MailItem::new)
                                .toList()))));
    com.shepherdjerred.thestorm.mail.adapter.paper.MailCapture.install(
        context, mail, captureFixture());
    var letters =
        new com.shepherdjerred.thestorm.mail.adapter.db.JooqLetters(context.database(), notices);
    context.services().provide(com.shepherdjerred.thestorm.mail.app.Letters.class, letters);
    var commands =
        new MailCommands(
            context,
            mail,
            new com.shepherdjerred.thestorm.mail.adapter.paper.LetterCommands(context, letters),
            context.services().require(SealedWorlds.class));
    var restorations =
        new RestoreCommands(context, new JooqItemRestorations(context.database(), notices));
    restorations.registerPermission();
    context.plugin().getServer().getPluginManager().registerEvents(commands, context.plugin());
    context
        .services()
        .find(UpdateMailFeed.class)
        .ifPresent(feed ->
            context
                .plugin()
                .getServer()
                .getPluginManager()
                .registerEvents(
                    new UpdateMailListener(context.time(), context.logger(), letters, feed),
                    context.plugin()));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              var registrar = context.commands(event.registrar());
              commands.register(registrar);
              restorations.register(registrar);
            });
  }

  private static com.shepherdjerred.thestorm.mail.adapter.paper.MailCapture.Fixture
      captureFixture() {
    try (var input =
        java.util.Objects.requireNonNull(
            MailModule.class.getResourceAsStream("/capture-mail-fixture.json"))) {
      return tools.jackson.databind.json.JsonMapper.builder()
          .build()
          .readValue(
              input, com.shepherdjerred.thestorm.mail.adapter.paper.MailCapture.Fixture.class);
    } catch (java.io.IOException failure) {
      throw new IllegalStateException("Cannot load mail capture fixture", failure);
    }
  }
}
