// 사이드바의 '시스템 · 밝게 · 어둡게' 선택입니다(docs/guides/T33.md 결정 1, 9).
// 글자 없는 라디오를 그대로 써서 화살표 키 이동과 읽어 주는 이름을 브라우저가 맡게 합니다.
import { THEME_CHOICES } from "../theme/theme.js";
import { useTheme } from "../theme/useTheme.js";

export function ThemeSwitch() {
  const { preference, setPreference } = useTheme();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 px-1 text-xs text-slate-500">화면 색상</legend>
      <div className="flex rounded-lg border border-line bg-tab p-0.5 text-xs">
        {THEME_CHOICES.map(({ value, label }) => {
          const selected = preference === value;
          return (
            <label
              key={value}
              className={`flex-1 cursor-pointer rounded-md px-2 py-1 text-center has-focus-visible:ring-2 has-focus-visible:ring-glass-cyan ${
                selected
                  ? "bg-panel font-semibold text-deep-teal shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <input
                type="radio"
                name="glasspod-theme"
                value={value}
                checked={selected}
                onChange={() => setPreference(value)}
                className="sr-only"
              />
              {label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
