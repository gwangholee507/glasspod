// HTTP 요청의 Host 헤더 검사입니다(docs/guides/T37.md). 로그인이 없는 API(D4)를 다른 사이트가
// DNS rebinding으로 부르지 못하게 합니다. rebinding 공격은 공격자의 호스트 이름이 서버를 가리키게 하는 것이라
// 요청의 Host가 그 이름입니다. localhost, IP 주소, 설정으로 더한 이름이 아니면 403으로 거절합니다.
// 포트는 보지 않습니다(port-forward는 8080이 아닌 포트도 쓰고, 포트는 공격 경로가 아닙니다).
import { isIPv4, isIPv6 } from "node:net";
import type { RequestHandler } from "express";
import type { ApiErrorBody } from "@glasspod/protocol";
import { log } from "./log.js";

// 설정 없이 늘 허용하는 호스트 이름입니다.
const ALWAYS_ALLOWED_NAME = "localhost";
// 호스트 이름 전체의 최대 길이(DNS)와 Host 헤더 전체의 최대 길이입니다.
const MAX_NAME_LENGTH = 253;
const MAX_HOST_HEADER_LENGTH = 255;
// DNS 라벨입니다. 영문 소문자·숫자·하이픈, 하이픈으로 시작하거나 끝나지 않고 63자까지입니다.
const LABEL_PATTERN = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const PORT_PATTERN = /^[0-9]{1,5}$/;
// 거절 로그는 서로 다른 Host를 이 수만큼만 남깁니다(결정 10). 로그 한 줄에 쓰는 Host는 이 길이까지입니다.
const MAX_LOGGED_HOSTS = 20;
const MAX_LOGGED_HOST_LENGTH = 100;

export interface ParsedHost {
  // 소문자로 바꾼 이름입니다. IPv6는 대괄호와 포트를 뗀 주소입니다.
  name: string;
  // IP 주소를 그대로 쓴 Host입니다.
  ip: boolean;
}

// 설정에 쓸 수 있는 호스트 이름인지입니다(소문자 DNS 이름, 포트·스킴·와일드카드·끝의 점 없음).
export function isHostName(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= MAX_NAME_LENGTH &&
    text.split(".").every((label) => LABEL_PATTERN.test(label))
  );
}

// 포트가 1~65535인 숫자인지입니다. 빈 포트(`localhost:`)도 거절합니다.
function isPort(text: string): boolean {
  if (!PORT_PATTERN.test(text)) {
    return false;
  }
  const port = Number(text);
  return port >= 1 && port <= 65535;
}

// Host 헤더 값에서 이름을 읽습니다. 모양이 이상하면 undefined이고, 그때는 거절합니다(결정 7).
export function parseHostHeader(
  value: string | undefined,
): ParsedHost | undefined {
  if (
    value === undefined ||
    value.length === 0 ||
    value.length > MAX_HOST_HEADER_LENGTH
  ) {
    return undefined;
  }
  if (value.startsWith("[")) {
    // [IPv6] 또는 [IPv6]:포트
    const close = value.indexOf("]");
    if (close < 0) {
      return undefined;
    }
    const address = value.slice(1, close);
    const rest = value.slice(close + 1);
    if (rest !== "" && !(rest.startsWith(":") && isPort(rest.slice(1)))) {
      return undefined;
    }
    // zone(%)이 있는 주소는 받지 않습니다.
    if (!isIPv6(address) || address.includes("%")) {
      return undefined;
    }
    return { name: address.toLowerCase(), ip: true };
  }
  const colon = value.indexOf(":");
  // 콜론이 둘 이상이면 대괄호 없는 IPv6입니다. Host로는 올 수 없는 모양입니다.
  if (colon >= 0 && value.indexOf(":", colon + 1) >= 0) {
    return undefined;
  }
  const name = (colon < 0 ? value : value.slice(0, colon)).toLowerCase();
  if (colon >= 0 && !isPort(value.slice(colon + 1))) {
    return undefined;
  }
  if (isIPv4(name)) {
    return { name, ip: true };
  }
  return isHostName(name) ? { name, ip: false } : undefined;
}

// 허용하는 Host인지입니다. extra는 설정(GLASSPOD_ALLOWED_HOSTS)으로 더한 소문자 이름입니다.
export function isAllowedHost(
  host: ParsedHost,
  extra: ReadonlySet<string>,
): boolean {
  return host.ip || host.name === ALWAYS_ALLOWED_NAME || extra.has(host.name);
}

// 허용하지 않는 Host의 요청을 403으로 거절하는 미들웨어입니다. /health 뒤, 나머지 라우트 앞에 붙입니다(결정 4, 5).
// 같은 Host의 거절은 처음 한 번만 로그에 남깁니다(결정 10).
export function hostGuard(extraHosts: readonly string[] = []): RequestHandler {
  const extra = new Set(extraHosts);
  const logged = new Set<string>();
  let limitNoticed = false;

  const note = (raw: string | undefined, remote: string | undefined): void => {
    const key = (raw ?? "").slice(0, MAX_LOGGED_HOST_LENGTH);
    if (logged.has(key)) {
      return;
    }
    if (logged.size >= MAX_LOGGED_HOSTS) {
      if (!limitNoticed) {
        limitNoticed = true;
        log.warn("host not allowed: further rejections are not logged", {
          limit: MAX_LOGGED_HOSTS,
        });
      }
      return;
    }
    logged.add(key);
    log.warn("host not allowed", {
      host: raw === undefined ? "(none)" : key,
      remote,
    });
  };

  return (request, response, next) => {
    const raw = request.headers.host;
    const host = parseHostHeader(raw);
    if (host !== undefined && isAllowedHost(host, extra)) {
      next();
      return;
    }
    note(raw, request.socket.remoteAddress);
    const body: ApiErrorBody = {
      error: "host-not-allowed",
      detail:
        host === undefined
          ? "Host header is missing or malformed"
          : `Host "${host.name}" is not allowed; add it to GLASSPOD_ALLOWED_HOSTS`,
    };
    response.set("Cache-Control", "no-store").status(403).json(body);
  };
}
