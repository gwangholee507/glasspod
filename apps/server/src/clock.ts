// 서버가 쓰는 시계 두 개입니다(docs/guides/T35.md 결정 4, 5).
// 벽시계(wall)는 시각입니다. 화면에 보이거나 저장하거나 바깥 시각과 견줄 때 씁니다. 앞뒤로 뛸 수 있습니다.
// 판단용 시계(steady)는 시간의 길이입니다. 뒤로 가지 않고, 벽시계가 뛰어도 그대로이고, 서버가 멈춰 있던 시간은 세지 않습니다.
// 판단용 시각은 이 프로세스 안에서 같은 Clock끼리만 견줍니다. 저장소와 API 본문에 넣지 않습니다.

// 판단용 시계가 한 번에 흐를 수 있는 시간입니다. 판단 주기(1초)마다 읽으므로, 이보다 크게 벌어졌으면 서버가 멈췄던 것입니다
// (이벤트 루프 막힘, 프로세스 정지, 맥 잠자기). 그동안에는 SDK가 보낸 것을 읽지 못했으므로 침묵으로 세지 않습니다.
export const MAX_CLOCK_STEP_MS = 1_500;

export interface Clock {
  // 시각(epoch ms)입니다.
  wall(): number;
  // 판단용 시각(ms)입니다. 값 자체는 뜻이 없고 두 값의 차이만 씁니다.
  steady(): number;
}

export interface ClockOptions {
  wall?: () => number;
  // 뒤로 가지 않는 시계입니다. 리눅스는 잠든 시간을 세지 않고 맥은 셉니다(docs/guides/T35.md 사전 확인).
  monotonic?: () => number;
  // 서버가 멈췄던 시간을 세지 않았을 때 부릅니다.
  onPause?: (skippedMs: number) => void;
}

export function createClock(options: ClockOptions = {}): Clock {
  const wall = options.wall ?? Date.now;
  const monotonic = options.monotonic ?? (() => performance.now());
  // 처음 읽은 때가 기준입니다. 서버가 시작하느라 걸린 시간은 멈춤이 아닙니다.
  let last: number | undefined;
  let value = 0;
  return {
    wall: () => wall(),
    steady: () => {
      const at = monotonic();
      const step = at - (last ?? at);
      last = at;
      value += Math.min(step, MAX_CLOCK_STEP_MS);
      if (step > MAX_CLOCK_STEP_MS) {
        options.onPause?.(step - MAX_CLOCK_STEP_MS);
      }
      return value;
    },
  };
}
