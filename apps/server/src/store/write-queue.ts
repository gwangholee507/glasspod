// DB에 쓰기를 부른 순서대로 하나씩 하는 대기열입니다(docs/guides/T32.md 결정 7, 8).
// 느리거나 끊긴 DB가 서버 메모리를 채우지 않게 길이에 상한이 있고,
// SDK 메시지마다 경고가 쌓이지 않게 연결 문제의 로그는 처음과 회복 때만 남깁니다.
import { log } from "../log.js";

// 아직 쓰지 못한 기록을 이만큼까지 들고 있습니다. 넘으면 새로 온 것을 버립니다.
export const MAX_PENDING_WRITES = 1_000;

export class WriteQueue {
  private readonly jobs: (() => Promise<void>)[] = [];
  // 대기열을 비우는 중이면 그 약속입니다.
  private draining: Promise<void> | undefined;
  private pendingWrites = 0;
  // 연결 문제를 알렸고 아직 회복되지 않았으면 true입니다. lost는 그동안 버린 기록 수입니다.
  private failing = false;
  private lost = 0;
  private closed = false;

  constructor(private readonly limit: number = MAX_PENDING_WRITES) {}

  // 기록 하나를 쓰는 일을 넣습니다. 다 썼거나 버렸으면 끝나고, 실패해도 던지지 않습니다.
  write(kind: string, work: () => Promise<void>): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    if (this.pendingWrites >= this.limit) {
      this.lose("write queue full");
      return Promise.resolve();
    }
    this.pendingWrites += 1;
    return new Promise((resolve) => {
      this.enqueue(async () => {
        try {
          await work();
          this.pendingWrites -= 1;
          this.recover();
        } catch (error) {
          this.pendingWrites -= 1;
          if (isDataError(error)) {
            // 이 기록의 값이 잘못된 것이라 DB는 살아 있습니다.
            log.warn("store write failed", {
              kind,
              detail: describeStoreError(error),
            });
          } else {
            this.lose(describeStoreError(error));
          }
        }
        resolve();
      });
    });
  }

  // 쓰기와 겹치지 않게 차례를 기다려 실행합니다(30분 정리). 결과와 오류를 그대로 돌려줍니다.
  run<T>(work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.enqueue(() => work().then(resolve, reject));
    });
  }

  // 새 쓰기를 받지 않고, 남은 것이 끝나기를 timeoutMs까지 기다립니다.
  async close(timeoutMs: number): Promise<void> {
    this.closed = true;
    if (this.draining !== undefined) {
      await settleWithin(this.draining, timeoutMs);
    }
  }

  private enqueue(job: () => Promise<void>): void {
    this.jobs.push(job);
    this.draining ??= this.drain();
  }

  private async drain(): Promise<void> {
    // 넣은 쪽이 draining을 받은 뒤에 시작합니다. 그래야 아래에서 비운 표시가 덮이지 않습니다.
    await Promise.resolve();
    let job = this.jobs.shift();
    while (job !== undefined) {
      await job();
      job = this.jobs.shift();
    }
    this.draining = undefined;
  }

  private lose(detail: string): void {
    if (!this.failing) {
      this.failing = true;
      log.warn("store unavailable", { detail });
    }
    this.lost += 1;
  }

  // 밀린 것을 모두 쓴 뒤에 회복을 알립니다. 대기열이 찬 채로 하나씩 성공할 때는 알리지 않습니다.
  private recover(): void {
    if (this.failing && this.pendingWrites === 0) {
      log.info("store recovered", { lost: this.lost });
      this.failing = false;
      this.lost = 0;
    }
  }
}

// 던지지 않는 일이 끝나기를 timeoutMs까지만 기다립니다. 서버가 내려갈 때 씁니다.
export async function settleWithin(
  work: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

// PostgreSQL이 값 때문에 거절한 오류입니다(SQLSTATE 22 데이터 예외, 23 제약 위반).
export function isDataError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^2[23][0-9A-Z]{3}$/.test(code);
}

// 로그에 쓸 오류 설명입니다. 여러 주소에 모두 실패한 접속 오류는 message가 비어 있어 code를 씁니다.
export function describeStoreError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { code } = error as { code?: unknown };
  return error.message || (typeof code === "string" ? code : error.name);
}
