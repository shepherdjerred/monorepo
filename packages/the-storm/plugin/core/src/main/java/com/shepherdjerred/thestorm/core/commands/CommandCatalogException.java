package com.shepherdjerred.thestorm.core.commands;

import java.io.Serial;

/**
 * A command registration that does not match the catalog. It is a startup error; the message starts
 * with {@link #PREFIX} so server logs can be checked for it.
 */
public final class CommandCatalogException extends IllegalStateException {

  /** Starts every message, for log checks such as the Paper smoke suite. */
  public static final String PREFIX = "Command catalog: ";

  @Serial private static final long serialVersionUID = 1L;

  CommandCatalogException(String message) {
    super(PREFIX + message);
  }
}
