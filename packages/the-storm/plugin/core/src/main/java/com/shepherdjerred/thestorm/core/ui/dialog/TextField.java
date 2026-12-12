package com.shepherdjerred.thestorm.core.ui.dialog;

/**
 * A single-line text input.
 *
 * @param label the field's label
 * @param initial the text it starts with
 * @param maxLength the longest text it accepts
 */
public record TextField(String label, String initial, int maxLength) {
  public TextField {
    if (label.isBlank() || maxLength < 1 || initial.length() > maxLength) {
      throw new IllegalArgumentException("invalid text field " + label);
    }
  }
}
