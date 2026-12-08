package io.github.gwangholee507.glasspod;

import java.io.IOException;
import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * SDK가 스스로 모으는 runtime.* 지표입니다(docs/guides/T31.md 'runtime 지표').
 * Node SDK와 뜻이 같은 값만 같은 이름을 씁니다. 읽을 수 없는 값은 보내지 않습니다.
 */
final class RuntimeSampler {
  // 컨테이너(cgroup) 메모리 한도는 시작할 때 한 번 읽습니다. 없으면 null입니다.
  private final Long memoryLimit = readMemoryLimit();

  List<Messages.Metric> collect() {
    List<Messages.Metric> values = new ArrayList<>();
    Log.guard(
        () -> {
          MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
          values.add(Messages.Metric.gauge("runtime.heap.used_bytes", heap.getUsed()));
          values.add(Messages.Metric.gauge("runtime.heap.total_bytes", heap.getCommitted()));
          if (heap.getMax() > 0) {
            values.add(Messages.Metric.gauge("runtime.heap.limit_bytes", heap.getMax()));
          }
        });
    Log.guard(
        () -> {
          Long rss = parseKilobytes(read(Path.of("/proc/self/status")), "VmRSS:");
          if (rss != null) {
            values.add(Messages.Metric.gauge("runtime.memory.rss_bytes", rss));
          }
        });
    if (memoryLimit != null) {
      values.add(Messages.Metric.gauge("runtime.memory.limit_bytes", memoryLimit));
    }
    Log.guard(
        () -> {
          Duration cpu = ProcessHandle.current().info().totalCpuDuration().orElse(null);
          if (cpu != null) {
            values.add(Messages.Metric.counter("runtime.cpu.total_ms", cpu.toMillis()));
          }
        });
    Log.guard(
        () -> {
          long count = 0;
          long timeMs = 0;
          for (GarbageCollectorMXBean gc : ManagementFactory.getGarbageCollectorMXBeans()) {
            // 알려 주지 않는 수집기는 -1입니다.
            count += Math.max(0, gc.getCollectionCount());
            timeMs += Math.max(0, gc.getCollectionTime());
          }
          values.add(Messages.Metric.counter("runtime.gc.count", count));
          values.add(Messages.Metric.counter("runtime.gc.time_ms", timeMs));
        });
    Log.guard(
        () ->
            values.add(
                Messages.Metric.gauge(
                    "runtime.threads.live", ManagementFactory.getThreadMXBean().getThreadCount())));
    return values;
  }

  private static String read(Path path) {
    try {
      return Files.isRegularFile(path) ? Files.readString(path) : null;
    } catch (IOException | RuntimeException error) {
      return null;
    }
  }

  private static Long readMemoryLimit() {
    // cgroup v2, 없으면 v1입니다.
    String limit = read(Path.of("/sys/fs/cgroup/memory.max"));
    if (limit == null) {
      limit = read(Path.of("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
    }
    return parseLimit(limit, parseKilobytes(read(Path.of("/proc/meminfo")), "MemTotal:"));
  }

  /** "VmRSS:   1234 kB" 모양의 줄을 바이트로 바꿉니다. 없으면 null입니다. */
  static Long parseKilobytes(String content, String key) {
    if (content == null) {
      return null;
    }
    for (String line : content.split("\n")) {
      if (line.startsWith(key)) {
        String[] parts = line.substring(key.length()).strip().split("\\s+");
        try {
          return Long.parseLong(parts[0]) * 1024;
        } catch (NumberFormatException invalid) {
          return null;
        }
      }
    }
    return null;
  }

  /** 한도가 없으면("max", 0, 또는 기계의 전체 메모리 이상) null입니다. */
  static Long parseLimit(String content, Long hostBytes) {
    if (content == null) {
      return null;
    }
    try {
      long limit = Long.parseLong(content.strip());
      return limit > 0 && (hostBytes == null || limit < hostBytes) ? limit : null;
    } catch (NumberFormatException unlimited) {
      return null;
    }
  }
}
