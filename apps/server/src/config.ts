// 서버 설정입니다. 환경에 따라 달라지는 값은 환경변수로 받고, 없으면 design.md의 값을 씁니다.
import { isHostName } from "./host-check.js";
import { AGENT_VERIFY_MODES } from "./identity.js";
import type { AgentVerifyMode } from "./identity.js";
import { STORE_KINDS } from "./store/store.js";
import type { StoreKind } from "./store/store.js";

export interface ServerConfig {
  // HTTP(/health)와 SDK WebSocket(/agent)을 함께 받는 포트입니다.
  port: number;
  // welcome으로 SDK에 알리는 metrics 주기(ms)와 1분 event 한도입니다(design.md 7.3).
  metricsIntervalMs: number;
  maxEventsPerMinute: number;
  // welcome 뒤 SDK에 heartbeat를 보내는 주기(ms)입니다. welcome으로도 알립니다(design.md 7.4).
  heartbeatIntervalMs: number;
  // 쿠버네티스에서 watch할 namespace입니다. 같은 이름은 한 번만 들어 있습니다(docs/guides/T12.md).
  namespaces: string[];
  // 조치할 수 있는 namespace입니다. 비면 조치가 꺼져 있습니다. 모두 namespaces 안에 있습니다(docs/guides/T21.md 결정 2).
  actionNamespaces: string[];
  // 클러스터 밖에서 쓸 kubeconfig context입니다. 없으면 클러스터 안에서만 watch합니다.
  kubeContext: string | undefined;
  // SDK 신원 확인 방식입니다. 없으면 쿠버네티스 접속 방식으로 정합니다(identity.ts의 chooseAgentVerify, T25).
  agentVerify: AgentVerifyMode | undefined;
  // 신원을 토큰으로 확인할 때 받을 토큰의 audience입니다. 앱 Pod의 projected 토큰 audience와 같아야 합니다(docs/guides/T30.md 결정 1, 8).
  tokenAudience: string;
  // 기록을 둘 저장소입니다(docs/guides/T11.md). memory(기본) 또는 postgres(docs/guides/T32.md)입니다.
  store: StoreKind;
  // PostgreSQL 접속 주소입니다. store가 postgres일 때만 있습니다. 비밀번호가 들어 있으므로 로그에 쓰지 않습니다.
  databaseUrl: string | undefined;
  // 자동 규칙 파일(YAML)의 경로입니다. 없으면 규칙이 꺼져 있습니다(docs/guides/T28.md 결정 1).
  // 클러스터에서는 ConfigMap glasspod-rules를 붙인 /etc/glasspod/rules/rules.yaml입니다.
  rulesFile: string | undefined;
  // 웹 화면 빌드 결과(apps/web/dist)가 있는 폴더입니다. 없으면 웹 화면을 제공하지 않고 API만 받습니다(docs/guides/T20.md 결정 1).
  // 폴더인지는 시작할 때 web.ts의 loadWebFiles가 확인합니다. 서버 이미지는 /app/apps/web/dist를 줍니다.
  webDir: string | undefined;
  // localhost와 IP 주소 말고 Host 헤더로 받을 호스트 이름입니다(소문자, 포트 없음). 없으면 더한 이름이 없습니다(docs/guides/T37.md 결정 8).
  allowedHosts: string[];
}

// 쿠버네티스 namespace 이름 규칙(DNS-1123 label)입니다.
const NAMESPACE_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const MAX_NAMESPACE_LENGTH = 63;

// Node 타이머가 받는 가장 긴 간격입니다. 넘으면 Node가 1ms로 바꿔 버립니다.
const MAX_TIMER_MS = 2_147_483_647;

type Env = Record<string, string | undefined>;

// 값이 없으면 기본값을 쓰고, 정수가 아니거나 범위를 벗어나면 시작하지 않도록 예외를 던집니다.
function readInteger(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${name} must be an integer from ${min} to ${max} (got "${raw}")`,
    );
  }
  return value;
}

// 쿠버네티스 namespace 이름 규칙에 맞는지입니다. 조회 API의 namespace 쿼리도 이것으로 봅니다(docs/guides/T14.md 결정 8).
export function isNamespaceName(text: string): boolean {
  return text.length <= MAX_NAMESPACE_LENGTH && NAMESPACE_PATTERN.test(text);
}

// 쉼표로 나눈 namespace 목록을 읽습니다. 빈 항목이나 규칙에 맞지 않는 이름이 있으면 시작하지 않습니다.
// 값이 없을 때 fallback이 빈 문자열이면 빈 목록입니다.
function readNamespaces(env: Env, name: string, fallback: string): string[] {
  const raw = env[name];
  const text = raw === undefined || raw.trim() === "" ? fallback : raw;
  if (text.trim() === "") {
    return [];
  }
  const namespaces: string[] = [];
  for (const part of text.split(",")) {
    const namespace = part.trim();
    if (!isNamespaceName(namespace)) {
      throw new Error(
        `${name} must be a comma-separated list of namespace names (got "${raw}")`,
      );
    }
    if (!namespaces.includes(namespace)) {
      namespaces.push(namespace);
    }
  }
  return namespaces;
}

// 쉼표로 나눈 호스트 이름 목록을 읽습니다. 소문자로 바꾸고, 포트·스킴·와일드카드가 있거나 빈 항목이 있으면 시작하지 않습니다.
function readAllowedHosts(env: Env): string[] {
  const name = "GLASSPOD_ALLOWED_HOSTS";
  const raw = readOptionalText(env, name);
  if (raw === undefined) {
    return [];
  }
  const hosts: string[] = [];
  for (const part of raw.split(",")) {
    const host = part.trim().toLowerCase();
    if (!isHostName(host)) {
      throw new Error(
        `${name} must be a comma-separated list of host names without port, scheme or wildcard (got "${raw}")`,
      );
    }
    if (!hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return hosts;
}

// 값이 없거나 공백뿐이면 undefined입니다.
function readOptionalText(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

// 토큰 audience의 기본값입니다(docs/guides/T30.md 결정 1).
export const DEFAULT_TOKEN_AUDIENCE = "glasspod";
// audience는 공백 없는 글이고 길이는 1~253자입니다.
const TOKEN_AUDIENCE_PATTERN = /^\S{1,253}$/;

function readTokenAudience(env: Env): string {
  const value = readOptionalText(env, "GLASSPOD_TOKEN_AUDIENCE");
  if (value === undefined) {
    return DEFAULT_TOKEN_AUDIENCE;
  }
  if (!TOKEN_AUDIENCE_PATTERN.test(value)) {
    throw new Error(
      "GLASSPOD_TOKEN_AUDIENCE must be 1 to 253 characters without whitespace",
    );
  }
  return value;
}

// PostgreSQL 접속 주소를 읽습니다. 비밀번호가 들어 있으므로 오류 문구에 값을 넣지 않습니다.
function readDatabaseUrl(env: Env): string {
  const name = "GLASSPOD_DATABASE_URL";
  const value = readOptionalText(env, name);
  if (value === undefined) {
    throw new Error(`${name} is required when GLASSPOD_STORE is postgres`);
  }
  const protocol = URL.canParse(value) ? new URL(value).protocol : undefined;
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new Error(`${name} must be a postgres:// or postgresql:// URL`);
  }
  return value;
}

// 정해진 값 가운데 하나를 읽습니다. 없으면 undefined, 목록에 없는 값이면 시작하지 않습니다.
function readOptionalChoice<T extends string>(
  env: Env,
  name: string,
  choices: readonly T[],
): T | undefined {
  const value = readOptionalText(env, name);
  if (value === undefined) {
    return undefined;
  }
  const choice = choices.find((candidate) => candidate === value);
  if (choice === undefined) {
    throw new Error(
      `${name} must be one of: ${choices.join(", ")} (got "${value}")`,
    );
  }
  return choice;
}

// 조치할 namespace를 읽습니다. 없으면 조치가 꺼져 있고, watch하지 않는 namespace가 있으면 시작하지 않습니다.
function readActionNamespaces(env: Env, watched: readonly string[]): string[] {
  const name = "GLASSPOD_ACTION_NAMESPACES";
  const namespaces = readNamespaces(env, name, "");
  const unwatched = namespaces.filter(
    (namespace) => !watched.includes(namespace),
  );
  if (unwatched.length > 0) {
    throw new Error(
      `${name} must be namespaces in GLASSPOD_NAMESPACES (not watched: ${unwatched.join(",")})`,
    );
  }
  return namespaces;
}

export function loadConfig(env: Env): ServerConfig {
  const namespaces = readNamespaces(
    env,
    "GLASSPOD_NAMESPACES",
    "glasspod-demo",
  );
  const store =
    readOptionalChoice(env, "GLASSPOD_STORE", STORE_KINDS) ?? "memory";
  return {
    port: readInteger(env, "GLASSPOD_PORT", 8080, 1, 65535),
    // 범위는 프로토콜 스키마(welcome)와 같습니다.
    metricsIntervalMs: readInteger(
      env,
      "GLASSPOD_METRICS_INTERVAL_MS",
      5000,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    maxEventsPerMinute: readInteger(
      env,
      "GLASSPOD_MAX_EVENTS_PER_MINUTE",
      120,
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    // 서버가 직접 타이머로 보내므로 상한은 Node 타이머 상한입니다.
    // 하한은 heartbeat가 모든 앱의 이벤트 루프를 바쁘게 만들지 않게 1초로 둡니다(스키마는 1 이상).
    heartbeatIntervalMs: readInteger(
      env,
      "GLASSPOD_HEARTBEAT_INTERVAL_MS",
      15_000,
      1000,
      MAX_TIMER_MS,
    ),
    namespaces,
    actionNamespaces: readActionNamespaces(env, namespaces),
    kubeContext: readOptionalText(env, "GLASSPOD_KUBE_CONTEXT"),
    agentVerify: readOptionalChoice(
      env,
      "GLASSPOD_AGENT_VERIFY",
      AGENT_VERIFY_MODES,
    ),
    tokenAudience: readTokenAudience(env),
    store,
    databaseUrl: store === "postgres" ? readDatabaseUrl(env) : undefined,
    rulesFile: readOptionalText(env, "GLASSPOD_RULES_FILE"),
    webDir: readOptionalText(env, "GLASSPOD_WEB_DIR"),
    allowedHosts: readAllowedHosts(env),
  };
}
