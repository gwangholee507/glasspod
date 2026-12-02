// 열린 SSE 연결이 멈춘 것을 알아챕니다(docs/guides/T20.md 결정 2).
// 서버는 조용할 때도 15초마다 ping 이벤트를 보냅니다. 연결이 반쯤 열린 채(네트워크가 바뀜, port-forward가 멈춤 등)
// 멈추면 브라우저(EventSource)는 오류를 내지 않으므로, 이 시간 동안 아무 이벤트도 없으면 화면이 직접 연결을 닫고 다시 엽니다.

// 서버의 KEEPALIVE_INTERVAL_MS(apps/server/src/stream.ts)와 같은 값입니다. protocol은 웹에 타입만 주므로(T17 결정 12) 따로 적습니다.
export const STREAM_PING_INTERVAL_MS = 15_000;
// ping을 세 번 놓치면 멈춘 것으로 봅니다. 한 번 늦거나 한 번 잃은 것은 견딥니다.
export const STREAM_STALL_LIMIT_MS = 3 * STREAM_PING_INTERVAL_MS;

export interface StreamWatchdog {
  // 이벤트를 받았거나 연결이 열렸을 때 부릅니다. 시간을 처음부터 다시 잽니다.
  touch(): void;
  // 연결이 끊겼거나 화면을 떠날 때 부릅니다. touch()를 다시 부르기 전까지 아무 일도 하지 않습니다.
  stop(): void;
}

// limitMs 동안 touch()가 없으면 onStall을 한 번 부릅니다. 부른 뒤에는 touch()를 다시 부를 때까지 쉽니다.
export function createStreamWatchdog(
  onStall: () => void,
  limitMs: number = STREAM_STALL_LIMIT_MS,
): StreamWatchdog {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  return {
    touch() {
      stop();
      timer = setTimeout(() => {
        timer = undefined;
        onStall();
      }, limitMs);
    },
    stop,
  };
}
