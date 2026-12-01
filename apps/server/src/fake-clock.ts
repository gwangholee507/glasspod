// 테스트용 가짜 시계입니다(docs/guides/T35.md 결정 14). 서버 코드에서는 쓰지 않습니다.
import type { Clock } from "./clock.js";

export interface FakeClock extends Clock {
  // 벽시계 시각입니다. 바꾸면 판단용 시계도 같은 만큼 흐릅니다.
  now: number;
  // 벽시계만 뜁니다. 판단용 시계는 그대로입니다.
  jumpWall(ms: number): void;
}

export function fakeClock(start: number): FakeClock {
  let wall = start;
  // 벽시계와 다른 값에서 시작해, 두 시각을 섞은 코드가 테스트에서 드러나게 합니다.
  let steady = 7;
  return {
    get now() {
      return wall;
    },
    set now(at: number) {
      steady += at - wall;
      wall = at;
    },
    jumpWall(ms) {
      wall += ms;
    },
    wall: () => wall,
    steady: () => steady,
  };
}
