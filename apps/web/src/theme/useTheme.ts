// 화면 테마의 저장·적용·구독입니다(docs/guides/T33.md 결정 3, 4, 8).
// 상태는 모듈 하나가 들고(고른 값, 시스템 설정), React는 useSyncExternalStore로 읽습니다.
// 바뀌면 <html data-theme>를 고칩니다. 첫 값은 index.html의 인라인 스크립트가 이미 정해 둡니다.
import { useCallback, useSyncExternalStore } from "react";
import { THEME_STORAGE_KEY, parsePreference, resolveTheme } from "./theme.js";
import type { ResolvedTheme, ThemePreference } from "./theme.js";

interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

// 사생활 보호 모드 등에서는 localStorage를 읽기만 해도 예외가 납니다. 그때는 저장이 없는 것으로 봅니다.
function readStored(): string | null {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(preference: ThemePreference): void {
  try {
    if (preference === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // 저장하지 못해도 이번 방문 동안은 바뀐 채로 둡니다.
  }
}

function systemDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

function compute(preference: ThemePreference): ThemeState {
  return { preference, resolved: resolveTheme(preference, systemDark()) };
}

let state: ThemeState | undefined;
const listeners = new Set<() => void>();

function current(): ThemeState {
  state ??= compute(parsePreference(readStored()));
  return state;
}

function apply(next: ThemeState): void {
  document.documentElement.dataset["theme"] = next.resolved;
}

// 값이 정말 바뀐 때만 새 객체를 만들어 알립니다(useSyncExternalStore는 같은 값이면 다시 그리지 않음).
function update(preference: ThemePreference): void {
  const next = compute(preference);
  const before = current();
  if (
    before.preference === next.preference &&
    before.resolved === next.resolved
  ) {
    return;
  }
  state = next;
  apply(next);
  for (const listener of listeners) {
    listener();
  }
}

let watching = false;
function watchBrowser(): void {
  if (watching) {
    return;
  }
  watching = true;
  // 시스템 설정이 바뀌면 '시스템'일 때만 따라갑니다.
  window.matchMedia(DARK_QUERY).addEventListener("change", () => {
    update(current().preference);
  });
  // 다른 탭에서 바꾼 값을 따라갑니다. key가 null이면 localStorage 전체를 비운 것입니다.
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) {
      update(parsePreference(readStored()));
    }
  });
}

// 화면을 그리기 전에 부릅니다(main.tsx). 인라인 스크립트가 정해 둔 값과 같게 맞추고, 화면에 선택 UI가
// 없을 때(아직 그리기 전)도 시스템 설정이 바뀌면 따라가게 지켜봅니다.
export function startTheme(): void {
  watchBrowser();
  apply(current());
}

function subscribe(listener: () => void): () => void {
  watchBrowser();
  listeners.add(listener);
  // 구독하기 전에 시스템 설정이나 저장 값이 바뀌었을 수 있어 한 번 맞춥니다.
  update(parsePreference(readStored()));
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): ThemeState {
  return current();
}

export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
} {
  const { preference, resolved } = useSyncExternalStore(subscribe, snapshot);
  const setPreference = useCallback((next: ThemePreference) => {
    writeStored(next);
    update(next);
  }, []);
  return { preference, resolved, setPreference };
}
