// ?raw는 Vite(와 Vitest)가 파일 글을 문자열로 가져오는 방법입니다. 웹 패키지에 node 타입을 들이지 않으려고 씁니다.
import html from "../../index.html?raw";
import { describe, expect, it } from "vitest";
import {
  THEME_CHOICES,
  THEME_STORAGE_KEY,
  parsePreference,
  resolveTheme,
} from "./theme.js";

describe("parsePreference", () => {
  it("저장된 light·dark는 그대로 읽는다", () => {
    expect(parsePreference("light")).toBe("light");
    expect(parsePreference("dark")).toBe("dark");
  });

  it("없거나 모르는 값은 시스템으로 본다", () => {
    expect(parsePreference(null)).toBe("system");
    expect(parsePreference("")).toBe("system");
    expect(parsePreference("system")).toBe("system");
    expect(parsePreference("Dark")).toBe("system");
    expect(parsePreference("auto")).toBe("system");
  });
});

describe("resolveTheme", () => {
  it("시스템이면 시스템 설정을 따른다", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("직접 고른 값은 시스템 설정과 상관없다", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("THEME_CHOICES", () => {
  it("시스템·밝게·어둡게 세 가지를 이 순서로 보인다", () => {
    expect(THEME_CHOICES.map((choice) => choice.value)).toEqual([
      "system",
      "light",
      "dark",
    ]);
  });
});

describe("index.html의 첫 그림 전 스크립트", () => {
  // 스크립트가 따로 한 벌 있어 저장 키가 어긋나면 새로 고칠 때마다 밝은 화면이 번쩍이다 바뀐다.
  it("theme.ts와 같은 저장 키를 쓴다", () => {
    expect(html).toContain(`getItem("${THEME_STORAGE_KEY}")`);
  });

  it("<html data-theme>를 정하고 시스템 설정을 본다", () => {
    expect(html).toContain("documentElement.dataset.theme");
    expect(html).toContain("(prefers-color-scheme: dark)");
  });
});
