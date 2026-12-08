package io.github.gwangholee507.glasspod;

import java.util.Locale;

/** event의 수준입니다(design.md 7.3). */
public enum EventLevel {
  INFO,
  WARN,
  ERROR;

  String wire() {
    return name().toLowerCase(Locale.ROOT);
  }
}
