// 앱 Pod에 붙인 ServiceAccount 토큰을 파일에서 읽습니다(design.md 9장, docs/guides/T30.md 결정 6, 7).
// 토큰은 비밀이라 경고와 디버그 로그에 값을 쓰지 않습니다. 읽을 수 없으면 토큰 없이 hello를 보내고,
// 서버가 token-missing으로 거절해 이유가 보입니다.
import { open } from "node:fs/promises";
import { debug, describeError, WarnOnce } from "./log.js";

// hello 스키마의 token 최대 길이입니다(packages/protocol/schema/sdk-message.schema.json).
export const MAX_TOKEN_LENGTH = 4096;
// 토큰(JWT)에 있는 글자입니다. 줄바꿈이나 공백이 섞인 파일은 토큰이 아닌 것으로 봅니다.
const TOKEN_PATTERN = /^[A-Za-z0-9._-]+$/;
// 토큰 뒤에 줄바꿈 하나가 붙어도 읽을 수 있도록 한도보다 한 글자 더 읽고, 넘는지 보려고 한 글자 더 읽습니다.
const READ_BYTES = MAX_TOKEN_LENGTH + 2;

export type TokenResult =
  { ok: true; token: string } | { ok: false; problem: string };

// 파일에서 토큰을 읽습니다. 큰 파일이나 /dev/zero를 가리켜도 메모리를 한도 이상 쓰지 않습니다.
// 문제는 값을 담지 않은 한 줄로 돌려줍니다. 예외를 던지지 않습니다.
export async function readTokenFile(path: string): Promise<TokenResult> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "r");
    const buffer = Buffer.alloc(READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, 0);
    if (bytesRead === READ_BYTES) {
      return {
        ok: false,
        problem: `the file is longer than ${MAX_TOKEN_LENGTH} characters`,
      };
    }
    const text = buffer.toString("utf8", 0, bytesRead).trim();
    if (text === "") {
      return { ok: false, problem: "the file is empty" };
    }
    if (text.length > MAX_TOKEN_LENGTH) {
      return {
        ok: false,
        problem: `the file is longer than ${MAX_TOKEN_LENGTH} characters`,
      };
    }
    if (!TOKEN_PATTERN.test(text)) {
      return { ok: false, problem: "the file does not look like a token" };
    }
    return { ok: true, token: text };
  } catch (error) {
    // fs 오류의 문구에는 경로만 있고 파일 내용은 없습니다.
    return { ok: false, problem: describeError(error) };
  } finally {
    await handle?.close().catch(() => {});
  }
}

// 연결할 때마다 부르는 읽기 함수를 만듭니다. kubelet이 만료 전에 파일을 갈아 끼우므로 매번 다시 읽습니다.
// 읽지 못하면 경고를 이유마다 한 번 남기고 undefined를 돌려줍니다.
export function createTokenReader(
  path: string,
  warnings = new WarnOnce(20),
): () => Promise<string | undefined> {
  return async () => {
    const result = await readTokenFile(path);
    if (result.ok) {
      debug(`token read (${result.token.length} characters)`);
      return result.token;
    }
    warnings.warn(
      `token:${result.problem}`,
      `cannot read GLASSPOD_TOKEN_FILE (${result.problem}); connecting without a token`,
    );
    return undefined;
  };
}
