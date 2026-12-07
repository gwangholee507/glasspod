import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WarnOnce } from "./log.js";
import { MAX_TOKEN_LENGTH, createTokenReader, readTokenFile } from "./token.js";

// 쿠버네티스 토큰(JWT)의 모양입니다. 값은 시험용입니다.
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOlsiZ2xhc3Nwb2QiXX0.c2lnbmF0dXJl";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "glasspod-token-"));
  file = join(dir, "token");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("readTokenFile", () => {
  it("reads the token and ignores a trailing newline", async () => {
    writeFileSync(file, `${TOKEN}\n`);
    expect(await readTokenFile(file)).toEqual({ ok: true, token: TOKEN });
  });

  it("accepts a token of exactly the maximum length", async () => {
    const token = "a".repeat(MAX_TOKEN_LENGTH);
    writeFileSync(file, token);
    expect(await readTokenFile(file)).toEqual({ ok: true, token });
  });

  it.each([
    ["is empty", ""],
    ["is only whitespace", " \n"],
    ["is one character too long", "a".repeat(MAX_TOKEN_LENGTH + 1)],
    ["is much longer than a token", "a".repeat(100_000)],
    ["has a space inside", "abc def"],
    ["has a line break inside", "abc\ndef"],
    ["is not made of token characters", `${TOKEN}!`],
  ])("rejects a file that %s", async (_name, content) => {
    writeFileSync(file, content);
    const result = await readTokenFile(file);
    expect(result.ok).toBe(false);
  });

  it("never puts the file content in the problem", async () => {
    writeFileSync(file, "secret value with spaces");
    const result = await readTokenFile(file);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("reports a missing file and a directory without throwing", async () => {
    const missing = await readTokenFile(join(dir, "none"));
    expect(missing).toMatchObject({ ok: false });
    expect(missing.ok === false && missing.problem).toContain("ENOENT");
    const directory = await readTokenFile(dir);
    expect(directory.ok).toBe(false);
  });
});

describe("createTokenReader", () => {
  it("reads the file again every time", async () => {
    const read = createTokenReader(file);
    writeFileSync(file, "first.token.value");
    expect(await read()).toBe("first.token.value");
    writeFileSync(file, "second.token.value");
    expect(await read()).toBe("second.token.value");
  });

  it("warns once per problem, without the token, and returns undefined", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = createTokenReader(file, new WarnOnce());
    expect(await read()).toBeUndefined();
    expect(await read()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("GLASSPOD_TOKEN_FILE");
    expect(warn.mock.calls[0]?.[0]).toContain("without a token");

    // 다른 이유는 따로 한 번 알립니다.
    writeFileSync(file, "");
    expect(await read()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
