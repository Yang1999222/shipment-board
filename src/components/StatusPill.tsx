import type { Tone } from "../types.ts";

export function StatusPill({ status, tone }: { status: string; tone: Tone }) {
  return (
    <span className="pill" data-tone={tone}>
      {status}
    </span>
  );
}
