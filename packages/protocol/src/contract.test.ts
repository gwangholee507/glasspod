// Java SDK의 계약 테스트입니다(docs/guides/T31.md 결정 21). packages/sdk-java/contract/의 파일을 Java 테스트는
// SDK가 만들고 읽는 메시지와 비교하고, 여기서는 JSON Schema로 검증합니다. 한쪽만 바뀌면 어느 한 테스트가 실패합니다.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  PROTOCOL_VERSION,
  parseSdkMessage,
  parseServerMessage,
  validateSnapshotData,
} from "./index.js";

const folder = new URL("../../sdk-java/contract/", import.meta.url);
const files = readdirSync(folder).filter((name) => name.endsWith(".json"));
const read = (name: string): string =>
  readFileSync(new URL(name, folder), "utf8");

describe("Java SDK contract", () => {
  test("every file is checked by one side", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(
      files.filter((name) => !/^(sdk|server)-[a-z-]+\.json$/.test(name)),
    ).toEqual([]);
  });

  test.each(files.filter((name) => name.startsWith("sdk-")))("%s", (name) => {
    const result = parseSdkMessage(read(name));
    expect(result).toMatchObject({ ok: true });
  });

  test.each(files.filter((name) => name.startsWith("server-")))(
    "%s",
    (name) => {
      const result = parseServerMessage(read(name));
      expect(result).toMatchObject({ ok: true });
    },
  );

  test("hello uses the current protocol version", () => {
    expect(JSON.parse(read("sdk-hello.json")).protocol).toBe(PROTOCOL_VERSION);
  });

  test("snapshot data matches its schema", () => {
    const { data } = JSON.parse(read("sdk-response-snapshot.json"));
    expect(validateSnapshotData(data)).toMatchObject({ ok: true });
  });
});
