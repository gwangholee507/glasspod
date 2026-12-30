// 조치·규칙 기록을 거르는 조건입니다. 메모리 저장소와, PostgreSQL 저장소가 아직 저장하지 못한 기록에 씁니다.
import type {
  ActionQuery,
  ActionRecord,
  RuleFiringQuery,
  RuleFiringRecord,
} from "./store.js";

export function matchesAction(
  record: ActionRecord,
  { namespace, pod }: ActionQuery,
): boolean {
  const { target } = record;
  return (
    (namespace === undefined || target.namespace === namespace) &&
    // Pod를 주면 그 Pod가 대상인 조치만입니다. 스케일 조정(Deployment 대상)은 뺍니다(docs/guides/T24.md 결정 14).
    (pod === undefined ||
      (target.kind === "pod" &&
        target.namespace === pod.namespace &&
        target.name === pod.name))
  );
}

export function matchesRuleFiring(
  record: RuleFiringRecord,
  { namespace, pod }: RuleFiringQuery,
): boolean {
  return (
    (namespace === undefined || record.target.namespace === namespace) &&
    (pod === undefined ||
      (record.pod.namespace === pod.namespace && record.pod.name === pod.name))
  );
}
