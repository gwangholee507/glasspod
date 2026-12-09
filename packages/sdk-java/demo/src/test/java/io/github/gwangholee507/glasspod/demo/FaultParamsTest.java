package io.github.gwangholee507.glasspod.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class FaultParamsTest {
  @Test
  void readsIntegersWithDefaultsAndRange() {
    assertThat(FaultParams.parse(null).integer("delayMs", 1500, 1, 60_000)).isEqualTo(1500);
    assertThat(FaultParams.parse("delayMs=").integer("delayMs", 1500, 1, 60_000)).isEqualTo(1500);
    assertThat(FaultParams.parse("delayMs=300&x=1").integer("delayMs", 1500, 1, 60_000))
        .isEqualTo(300);
    for (String bad : new String[] {"delayMs=abc", "delayMs=0", "delayMs=60001", "delayMs=1.5"}) {
      assertThatThrownBy(() -> FaultParams.parse(bad).integer("delayMs", 1500, 1, 60_000))
          .isInstanceOf(FaultParams.InvalidValueException.class)
          .hasMessageContaining("from 1 to 60000");
    }
    assertThatThrownBy(() -> FaultParams.parse("a=1&a=2"))
        .isInstanceOf(FaultParams.InvalidValueException.class);
  }

  @Test
  void readsCrashKind() {
    assertThat(FaultParams.parse(null).crashKind()).isEqualTo(Faults.CrashKind.EXIT);
    assertThat(FaultParams.parse("kind=exit").crashKind()).isEqualTo(Faults.CrashKind.EXIT);
    assertThat(FaultParams.parse("kind=halt").crashKind()).isEqualTo(Faults.CrashKind.HALT);
    assertThatThrownBy(() -> FaultParams.parse("kind=oom").crashKind())
        .isInstanceOf(FaultParams.InvalidValueException.class);
  }
}
