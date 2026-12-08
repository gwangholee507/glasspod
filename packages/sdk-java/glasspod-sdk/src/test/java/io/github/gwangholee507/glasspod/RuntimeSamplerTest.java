package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class RuntimeSamplerTest {
  @Test
  void readsProcFiles() {
    String status = "Name:\tjava\nVmRSS:\t  1024 kB\nThreads:\t30\n";
    assertThat(RuntimeSampler.parseKilobytes(status, "VmRSS:")).isEqualTo(1024 * 1024L);
    assertThat(RuntimeSampler.parseKilobytes(status, "MemTotal:")).isNull();
    assertThat(RuntimeSampler.parseKilobytes(null, "VmRSS:")).isNull();
  }

  @Test
  void treatsNoLimitAsAbsent() {
    long host = 8L << 30;
    assertThat(RuntimeSampler.parseLimit("268435456\n", host)).isEqualTo(268435456L);
    assertThat(RuntimeSampler.parseLimit("max\n", host)).isNull();
    // cgroup v1은 한도가 없으면 매우 큰 수입니다.
    assertThat(RuntimeSampler.parseLimit("9223372036854771712", host)).isNull();
    assertThat(RuntimeSampler.parseLimit(null, host)).isNull();
  }

  @Test
  void sendsTheNamesTheServerKnows() {
    assertThat(new RuntimeSampler().collect())
        .extracting(Messages.Metric::name)
        .contains(
            "runtime.heap.used_bytes",
            "runtime.heap.total_bytes",
            "runtime.heap.limit_bytes",
            "runtime.cpu.total_ms",
            "runtime.gc.count",
            "runtime.gc.time_ms",
            "runtime.threads.live")
        .allMatch(name -> name.matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+"))
        .noneMatch(name -> name.startsWith("runtime.event_loop."));
  }
}
