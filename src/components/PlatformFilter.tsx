import { PLATFORM_ALL } from "../lib/platformFilter.ts";

export function PlatformFilter({
  platforms,
  value,
  onChange,
}: {
  platforms: string[];
  value: string;
  onChange: (platform: string) => void;
}) {
  if (platforms.length === 0) return null;
  return (
    <div className="platform-filters" role="group" aria-label="按平台筛选">
      <button
        type="button"
        aria-pressed={value === PLATFORM_ALL}
        onClick={() => onChange(PLATFORM_ALL)}
      >
        全部平台
      </button>
      {platforms.map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={value === p}
          onClick={() => onChange(p)}
          title={p}
        >
          {p}
        </button>
      ))}
    </div>
  );
}
