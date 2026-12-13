// 바깥에서 되풀이할 수 있는 거절을, 처음 보는 값만 경고로 남깁니다. 같은 요청을 반복해도 로그가 넘치지 않게 합니다
// (docs/guides/T37.md 결정 10). Host 검사(host-check.ts)와 Origin 검사(origin-check.ts)가 씁니다.
import { log } from "./log.js";
import type { LogFields } from "./log.js";

// 서로 다른 값은 이 수만큼만 남깁니다.
const MAX_DISTINCT_VALUES = 20;
// 값을 견주고 남길 때는 이 길이까지만 씁니다.
const MAX_VALUE_LENGTH = 100;

// field는 값을 남길 필드 이름이고, rest는 그 뒤에 붙일 필드입니다.
export function createDistinctWarn(
  message: string,
  field: string,
): (value: string, rest?: LogFields) => void {
  const seen = new Set<string>();
  let limitNoticed = false;

  return (value, rest) => {
    const key = value.slice(0, MAX_VALUE_LENGTH);
    if (seen.has(key)) {
      return;
    }
    if (seen.size >= MAX_DISTINCT_VALUES) {
      if (!limitNoticed) {
        limitNoticed = true;
        log.warn(`${message}: further rejections are not logged`, {
          limit: MAX_DISTINCT_VALUES,
        });
      }
      return;
    }
    seen.add(key);
    log.warn(message, { [field]: key, ...rest });
  };
}
