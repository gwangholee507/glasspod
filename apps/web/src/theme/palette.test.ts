// index.css의 색이 읽을 수 있는 대비를 지키는지 잠급니다(docs/guides/T33.md 결정 14).
// 사용자가 대비 값을 보고 어두운 색을 골랐으므로, 나중에 값을 고치다 글자가 안 읽히게 되지 않게 합니다.
import { describe, expect, it } from "vitest";

// Vitest는 .css를 ?raw로 가져와도 빈 글로 바꿔 버리므로 파일을 직접 읽습니다. 웹 패키지의 tsconfig에는 node 타입을
// 들이지 않아(브라우저 코드와 타입이 섞임) 모듈 이름을 변수로 넘겨 가져옵니다.
const NODE_FS = "node:fs";
const { readFileSync } = (await import(NODE_FS)) as {
  readFileSync: (path: URL, encoding: "utf8") => string;
};
const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");

// '--이름: #rrggbb;' 줄만 읽습니다(rgb()나 var()는 건너뜀).
function readColors(block: string): Map<string, string> {
  const colors = new Map<string, string>();
  for (const match of block.matchAll(
    /--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g,
  )) {
    colors.set(match[1] as string, (match[2] as string).toLowerCase());
  }
  return colors;
}

function blockOf(opening: RegExp): string {
  const match = opening.exec(css);
  if (match === null) {
    throw new Error(`index.css에서 ${String(opening)} 블록을 못 찾음`);
  }
  const start = css.indexOf("{", match.index) + 1;
  const end = css.indexOf("\n}", start);
  return css.slice(start, end);
}

const light = readColors(blockOf(/@theme\s*\{/));
const darkOverrides = readColors(blockOf(/:root\[data-theme="dark"\]\s*\{/));
// 어두운 화면은 덮어쓰지 않은 색(코랄, 위험 배지의 글자)을 밝은 값 그대로 씁니다.
const dark = new Map([...light, ...darkOverrides]);

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

function color(name: string): string {
  const value = dark.get(name);
  if (value === undefined) {
    throw new Error(`어두운 화면에 --color-${name}이 없음`);
  }
  return value;
}

describe("어두운 화면의 색", () => {
  it("덮어쓰는 색은 모두 밝은 화면에 있는 이름이다(오타 방지)", () => {
    // slate는 Tailwind 기본 색이라 @theme에 없고 어두울 때만 덮어씁니다.
    const unknown = [...darkOverrides.keys()].filter(
      (name) => !light.has(name) && !name.startsWith("slate-"),
    );
    expect(unknown).toEqual([]);
  });

  // [글자, 바탕, 쓰이는 곳]. 글자는 4.5:1(WCAG AA) 이상.
  const TEXT_PAIRS: ReadonlyArray<[string, string, string]> = [
    ["slate-900", "panel", "제목"],
    ["slate-800", "panel", "본문"],
    ["slate-800", "paper", "페이지 바탕 위 본문"],
    ["slate-700", "panel", "메뉴"],
    ["slate-600", "panel", "보조"],
    ["slate-600", "neutral-wash", "안내 줄·칩"],
    ["slate-500", "panel", "작은 설명"],
    ["slate-500", "paper", "페이지 바탕 위 설명"],
    ["slate-500", "tab", "표 머리"],
    ["slate-400", "panel", "자리표시·약한 글자"],
    ["deep-teal", "panel", "제목·버튼 글자"],
    ["deep-teal", "paper", "페이지 바탕 위 제목"],
    ["deep-teal", "tab", "탭 위 글자"],
    ["deep-teal", "mist", "정상 배지·선택된 메뉴"],
    ["glass-cyan", "panel", "강조 글자"],
    ["glass-cyan", "paper", "페이지 바탕 위 강조"],
    ["warning-ink", "warning-wash", "주의 배지·안내"],
    ["warning-ink", "panel", "주의 버튼 글자"],
    ["neutral-ink", "neutral-wash", "없음 배지"],
    ["critical-ink", "coral", "위험 배지"],
    ["on-primary", "primary", "주요 버튼"],
  ];

  it.each(TEXT_PAIRS)("%s 글자는 %s 위에서 4.5:1 이상이다 (%s)", (fg, bg) => {
    expect(contrast(color(fg), color(bg))).toBeGreaterThanOrEqual(4.5);
  });

  // 글자가 아닌 것(선, 점, 막대)은 3:1 이상.
  const GRAPHIC_PAIRS: ReadonlyArray<[string, string, string]> = [
    ["glass-cyan", "panel", "차트의 이 Pod 선·정상 점"],
    ["neutral-mark", "panel", "차트의 다른 Pod 선·없음 점"],
    ["coral", "panel", "위험 점·재시작 점선"],
  ];

  it.each(GRAPHIC_PAIRS)("%s는 %s 위에서 3:1 이상이다 (%s)", (fg, bg) => {
    expect(contrast(color(fg), color(bg))).toBeGreaterThanOrEqual(3);
  });
});
