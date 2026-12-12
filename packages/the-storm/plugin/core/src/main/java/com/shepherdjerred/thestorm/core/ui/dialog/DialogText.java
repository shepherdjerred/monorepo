package com.shepherdjerred.thestorm.core.ui.dialog;

/**
 * The words on a dialog.
 *
 * @param title the dialog title
 * @param body the explanation above the input or buttons
 * @param confirm the label of the button that applies the choice
 */
public record DialogText(String title, String body, String confirm) {
  public DialogText {
    if (title.isBlank() || body.isBlank() || confirm.isBlank()) {
      throw new IllegalArgumentException("dialog text must not be blank");
    }
  }
}
