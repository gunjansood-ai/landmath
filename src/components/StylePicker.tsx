"use client";

/**
 * House-style tiles — one tap to choose the look, each with a tiny silhouette
 * so the difference (flat box vs gables vs hips) is visible before rendering.
 * Used on the Visualize entry card and inside the rendering studio.
 */

import { STYLE_IDS, STYLE_SHORT, type StyleId } from "@/lib/render/types";

/** Simple front-elevation outlines, 48 × 32. */
const SILHOUETTE: Record<StyleId, React.ReactNode> = {
  nw_midcentury: (
    <>
      <rect x="7" y="15" width="34" height="13" />
      <path d="M3 13.5 H45" strokeWidth="2.6" />
      <rect x="29" y="6" width="6" height="8" />
    </>
  ),
  contemporary: (
    <>
      <rect x="5" y="16" width="22" height="12" />
      <rect x="21" y="7" width="22" height="21" />
    </>
  ),
  transitional: (
    <>
      <path d="M7 28 V15 L17 6 L27 15 V28 Z" />
      <rect x="27" y="15" width="15" height="13" />
    </>
  ),
  modern_farmhouse: (
    <>
      <path d="M9 28 V13 L19 3 L29 13 V28 Z" />
      <path d="M29 28 V19 L36 13 L43 19 V28 Z" />
    </>
  ),
  craftsman: (
    <>
      <path d="M5 28 V17 L24 6 L43 17 V28 Z" />
      <path d="M11 28 V21 H37 V28" />
    </>
  ),
  nw_traditional: (
    <>
      <path d="M5 28 V17 L13 8 H35 L43 17 V28 Z" />
      <rect x="30" y="3" width="4" height="6" />
    </>
  ),
};

export default function StylePicker({
  value,
  onChange,
  compact = false,
}: {
  value: StyleId | null;
  onChange: (style: StyleId) => void;
  /** Smaller tiles without the hint line (entry card). */
  compact?: boolean;
}) {
  return (
    <div className={compact ? "flex flex-wrap gap-1.5" : "grid grid-cols-2 gap-2 sm:grid-cols-3"} role="radiogroup" aria-label="House style">
      {STYLE_IDS.map((id) => {
        const active = value === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(id)}
            className={`flex items-center gap-2 rounded-xl border text-left transition-colors ${compact ? "px-2 py-1.5" : "px-3 py-2"} ${
              active
                ? "border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900"
                : "border-gray-200 bg-white text-gray-800 hover:border-gray-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            }`}
          >
            <svg
              viewBox="0 0 48 32"
              className={compact ? "h-5 w-[30px] shrink-0" : "h-7 w-[42px] shrink-0"}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              strokeLinecap="round"
              aria-hidden="true"
            >
              {SILHOUETTE[id]}
              <path d="M2 28 H46" strokeWidth="1.2" />
            </svg>
            <span className="min-w-0">
              <span className={`block font-semibold leading-tight ${compact ? "text-[11px]" : "text-xs"}`}>{STYLE_SHORT[id].name}</span>
              {!compact && (
                <span className={`block text-[11px] leading-snug ${active ? "text-white/75 dark:text-gray-600" : "text-gray-500 dark:text-slate-400"}`}>
                  {STYLE_SHORT[id].hint}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
