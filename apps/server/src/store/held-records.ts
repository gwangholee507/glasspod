// DB에 저장하지 못한 조치·규칙 기록을 들고 있다가 DB가 돌아오면 다시 씁니다(docs/guides/T60.md).
// 쓰기 대기열(write-queue.ts)과 따로입니다. 대기열은 장애 중에 온 기록을 버리지만, 여기 것은 버리지 않습니다.
// 서버가 다시 시작되면 들고 있던 것은 사라집니다.
import { log } from "../log.js";
import {
  describeStoreError,
  isDataError,
  settleWithin,
} from "./write-queue.js";

// 들고 있는 것이 있을 때 다시 쓰는 간격입니다. 앞 시도가 끝난 뒤부터 셉니다(결정 3).
export const RETRY_INTERVAL_MS = 5_000;

export interface HeldRecordsOptions<T> {
  // 로그에 쓰는 기록 종류입니다.
  kind: string;
  // 이만큼까지 들고 있습니다. 넘으면 먼저 들고 있던 것부터 버립니다.
  limit: number;
  // 기록 하나를 DB에 씁니다. 앞 시도가 실은 저장됐을 수 있으므로 같은 id를 두 번 써도 한 건이어야 합니다(결정 2).
  write: (record: T) => Promise<void>;
}

export class HeldRecords<T extends { id: string }> {
  // 들고 있는 기록입니다. Map은 넣은 순서를 지킵니다.
  private readonly held = new Map<string, T>();
  private timer: NodeJS.Timeout | undefined;
  // 다시 쓰는 중이면 그 약속입니다. 한 번에 하나만 합니다.
  private flushing: Promise<void> | undefined;
  // 들고 있기 시작한 뒤에 다시 써서 저장한 수와, 상한이나 값 문제로 버린 수입니다.
  private stored = 0;
  private lost = 0;
  private closed = false;

  constructor(private readonly options: HeldRecordsOptions<T>) {}

  // 바로 쓰고, DB에 닿지 못했으면 들고 있습니다. 다시 써도 소용없는 오류(값 문제)와 닫힌 뒤의 실패는 던집니다(결정 6, 10).
  async add(record: T): Promise<void> {
    try {
      await this.options.write(record);
    } catch (error) {
      if (this.closed || isDataError(error)) {
        throw error;
      }
      this.hold(record, error);
    }
  }

  // 아직 저장하지 못한 기록입니다. 들고 있기 시작한 순서입니다.
  list(): T[] {
    return [...this.held.values()];
  }

  // 한 번 더 써 보고, timeoutMs 안에 저장하지 못한 것은 버렸다고 알립니다.
  async close(timeoutMs: number): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.held.size > 0) {
      await settleWithin(this.flush(), timeoutMs);
    }
    if (this.held.size > 0) {
      log.warn("held records lost", {
        kind: this.options.kind,
        count: this.held.size,
      });
    }
  }

  private hold(record: T, error: unknown): void {
    const { kind, limit } = this.options;
    this.held.set(record.id, record);
    const [oldest] = this.held.keys();
    if (this.held.size > limit && oldest !== undefined) {
      this.held.delete(oldest);
      this.lost += 1;
    }
    log.warn("record held", {
      kind,
      held: this.held.size,
      detail: describeStoreError(error),
    });
    this.schedule();
  }

  // 다시 쓰는 중에는 걸지 않습니다. 끝나면 남은 것을 보고 다시 겁니다.
  private schedule(): void {
    if (
      this.closed ||
      this.timer !== undefined ||
      this.flushing !== undefined ||
      this.held.size === 0
    ) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().then(() => this.schedule());
    }, RETRY_INTERVAL_MS);
    this.timer.unref();
  }

  private flush(): Promise<void> {
    this.flushing ??= this.writeHeld().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  // 들고 있는 것을 차례로 씁니다. DB에 닿지 못하면 거기서 멈춥니다(결정 7). 던지지 않습니다.
  // Map을 도는 동안 새로 들어온 기록도 이어서 쓰고, 상한에 밀려 빠진 기록은 건너뜁니다.
  private async writeHeld(): Promise<void> {
    const { kind } = this.options;
    for (const [id, record] of this.held) {
      try {
        await this.options.write(record);
        this.stored += 1;
      } catch (error) {
        if (!isDataError(error)) {
          return;
        }
        this.lost += 1;
        log.warn("store write failed", {
          kind,
          detail: describeStoreError(error),
        });
      }
      this.held.delete(id);
    }
    log.info("held records stored", {
      kind,
      stored: this.stored,
      lost: this.lost,
    });
    this.stored = 0;
    this.lost = 0;
  }
}
