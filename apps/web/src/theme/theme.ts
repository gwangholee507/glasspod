// 화면 테마(밝게·어둡게)를 정하는 순수 함수입니다(docs/guides/T33.md).
// 저장 값 읽기와 시스템 설정과의 조합만 여기 있고, 브라우저를 건드리는 일은 useTheme.ts가 합니다.

// 사용자가 고르는 값입니다. 'system'은 브라우저(OS)의 설정을 따릅니다.
export type ThemePreference = "system" | "light" | "dark";

// 실제로 그리는 값입니다. <html data-theme>에 그대로 들어갑니다.
export type ResolvedTheme = "light" | "dark";

// localStorage 키입니다. 값은 'light' 또는 'dark'이고 'system'은 키를 지웁니다(결정 3).
// index.html의 인라인 스크립트가 같은 키를 쓰므로 바꾸면 거기도 고칩니다(theme.test.ts가 견줌).
export const THEME_STORAGE_KEY = "glasspod.theme";

// 메뉴에 보이는 순서와 글입니다.
export const THEME_CHOICES: ReadonlyArray<{
  value: ThemePreference;
  label: string;
}> = [
  { value: "system", label: "시스템" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

// 저장된 글을 고른 값으로 바꿉니다. 없거나 모르는 값이면 시스템입니다.
export function parsePreference(stored: string | null): ThemePreference {
  return stored === "light" || stored === "dark" ? stored : "system";
}

// 고른 값과 시스템 설정으로 실제 테마를 정합니다.
export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
): ResolvedTheme {
  if (preference === "system") {
    return systemDark ? "dark" : "light";
  }
  return preference;
}
