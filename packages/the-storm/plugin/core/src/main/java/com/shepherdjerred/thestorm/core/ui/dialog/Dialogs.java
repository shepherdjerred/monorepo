package com.shepherdjerred.thestorm.core.ui.dialog;

import com.shepherdjerred.thestorm.core.domain.CoreCopy;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.dialog.DialogResponseView;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.input.DialogInput;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.IntConsumer;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * Confirmation, slider and text dialogs. Each has one confirm button and one cancel button, so
 * Geyser can show it as a Bedrock form. Callbacks run once, on the main thread, for the player who
 * clicked; submitted values are checked here, since they come from the client. Chest menus stay the
 * default; use a dialog only to ask for a number, some text or a confirmation.
 */
public final class Dialogs {

  private static final String VALUE = "value";

  private final Server server;
  private final Scheduler scheduler;
  private final ClickCallback.Options once;

  public Dialogs(Server server, Scheduler scheduler, Duration lifetime) {
    this.server = server;
    this.scheduler = scheduler;
    this.once = ClickCallback.Options.builder().uses(1).lifetime(lifetime).build();
  }

  /**
   * Asks {@code player} to confirm; {@code onConfirm} or {@code onCancel} runs with their answer.
   */
  public void confirm(
      Player player, DialogText text, Consumer<Player> onConfirm, Consumer<Player> onCancel) {
    player.showDialog(
        dialog(
            text,
            List.of(),
            button(text.confirm(), (view, audience) -> run(player, audience, onConfirm)),
            button(CoreCopy.dialogCancel(), (view, audience) -> run(player, audience, onCancel))));
  }

  /**
   * Asks {@code player} for a whole number with a slider. {@code onValue} gets a value within the
   * slider's bounds; an out-of-range submission is dropped.
   */
  public void slider(Player player, DialogText text, Slider slider, IntConsumer onValue) {
    var input =
        DialogInput.numberRange(
                VALUE, Component.text(slider.label()), (float) slider.min(), (float) slider.max())
            .step(1f)
            .initial((float) slider.initial())
            .build();
    player.showDialog(
        dialog(
            text,
            List.of(input),
            button(
                text.confirm(),
                (view, audience) -> {
                  var value = view.getFloat(VALUE);
                  if (value != null && slider.accepts(value)) {
                    var number = Math.round(value);
                    run(player, audience, ignored -> onValue.accept(number));
                  }
                }),
            button(CoreCopy.dialogCancel(), (view, audience) -> {})));
  }

  /**
   * Asks {@code player} for one line of text. {@code onText} gets the stripped text, at most the
   * field's length; anything longer is dropped.
   */
  public void text(Player player, DialogText text, TextField field, Consumer<String> onText) {
    var input =
        DialogInput.text(VALUE, Component.text(field.label()))
            .initial(field.initial())
            .maxLength(field.maxLength())
            .build();
    player.showDialog(
        dialog(
            text,
            List.of(input),
            button(
                text.confirm(),
                (view, audience) -> {
                  var value = view.getText(VALUE);
                  if (value != null && value.length() <= field.maxLength()) {
                    var stripped = value.strip();
                    run(player, audience, ignored -> onText.accept(stripped));
                  }
                }),
            button(CoreCopy.dialogCancel(), (view, audience) -> {})));
  }

  private record Click(String label, ResponseHandler handler) {}

  @FunctionalInterface
  private interface ResponseHandler {
    void handle(DialogResponseView view, Audience audience);
  }

  private static Click button(String label, ResponseHandler handler) {
    return new Click(label, handler);
  }

  private Dialog dialog(DialogText text, List<DialogInput> inputs, Click confirm, Click cancel) {
    var base =
        DialogBase.builder(Component.text(text.title()))
            .canCloseWithEscape(true)
            .afterAction(DialogBase.DialogAfterAction.CLOSE)
            .body(List.of(DialogBody.plainMessage(Component.text(text.body()))))
            .inputs(inputs)
            .build();
    return Dialog.create(factory ->
        factory.empty().base(base).type(DialogType.confirmation(action(confirm), action(cancel))));
  }

  private ActionButton action(Click click) {
    return ActionButton.builder(Component.text(click.label()))
        .action(
            DialogAction.customClick(
                (view, audience) -> click.handler().handle(view, audience), once))
        .build();
  }

  private void run(Player recipient, Audience audience, Consumer<Player> action) {
    if (!(audience instanceof Player player)
        || !recipient.getUniqueId().equals(player.getUniqueId())) {
      return;
    }
    if (server.isPrimaryThread()) {
      action.accept(player);
    } else {
      scheduler.runOnMainThread(() -> {
        if (player.isOnline()) {
          action.accept(player);
        }
      });
    }
  }
}
