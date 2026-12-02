"use client";

/**
 * Front door for concept renderings.
 *
 * Sits directly under the verdict so "what would it look like?" is the next
 * thing you see after "does it pencil?". Collapsed, it is a single card:
 * the newest saved rendering as a banner when there is one, an invitation
 * when there isn't. Opening it reveals the full design + render studio.
 *
 * The collapsed card only lists saved renderings (free); nothing is
 * researched or generated until the studio is opened.
 */

import { useEffect, useState } from "react";
import { Camera, ChevronUp, ImageIcon, Ruler, Sparkles } from "lucide-react";
import ConceptRenderings from "@/components/ConceptRenderings";
import { VIEW_LABELS, type RenderMeta } from "@/lib/render/types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyKey: string;
  address: string;
  city: string;
  state: string;
  county: string;
  zoningCode: string;
  lotSizeSqft: number;
  suggestedSqft?: number;
}

export const VISUALIZE_ANCHOR = "visualize";

export default function VisualizeEntry({ open, onOpenChange, ...studio }: Props) {
  const { propertyKey } = studio;
  const [renders, setRenders] = useState<RenderMeta[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/render?property=${encodeURIComponent(propertyKey)}`, { cache: "no-store" });
        const data = (await res.json()) as { renders?: RenderMeta[] };
        if (!cancelled) setRenders(data.renders ?? []);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [propertyKey]);

  // Banner: prefer the arrival view, else the newest picture.
  const hero = renders.find((r) => r.view === "arrival") ?? renders[0];
  const thumbs = renders.filter((r) => r.id !== hero?.id).slice(0, 3);

  return (
    <section id={VISUALIZE_ANCHOR} className="mt-4 scroll-mt-20">
      <div className="overflow-hidden rounded-2xl border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800">
        {!open && hero && (
          <button onClick={() => onOpenChange(true)} className="group relative block w-full text-left" aria-label="Open concept renderings">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/render/image?id=${hero.id}`}
              alt={`${VIEW_LABELS[hero.view] ?? "Concept"} rendering of a house on this lot`}
              className="aspect-[21/9] w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-white/80">Concept renderings</p>
                <p className="text-base font-bold text-white leading-tight">What could be built here</p>
                <p className="text-xs text-white/80">
                  {renders.length} saved view{renders.length === 1 ? "" : "s"} · concept only, plan is to scale
                </p>
              </div>
              <span className="shrink-0 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-gray-900 shadow group-hover:bg-gray-100">
                Open studio
              </span>
            </div>
            {thumbs.length > 0 && (
              <div className="absolute right-3 top-3 flex gap-1.5">
                {thumbs.map((t) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={t.id}
                    src={`/api/render/image?id=${t.id}`}
                    alt=""
                    className="h-12 w-[72px] rounded-lg border-2 border-white/90 object-cover shadow"
                    loading="lazy"
                  />
                ))}
              </div>
            )}
          </button>
        )}

        {!open && !hero && (
          <button
            onClick={() => onOpenChange(true)}
            className="group flex w-full items-center gap-4 bg-gradient-to-r from-emerald-50 via-white to-amber-50 p-4 text-left dark:from-emerald-900/20 dark:via-slate-800 dark:to-amber-900/10 md:p-5"
          >
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gray-900 text-white dark:bg-white dark:text-gray-900">
              <Sparkles size={22} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-bold text-gray-900 dark:text-white leading-tight">See what you could build here</span>
              <span className="mt-0.5 block text-xs text-gray-600 dark:text-slate-300">
                A to-scale site plan from this lot&apos;s real setbacks, then photo-style views of a house that fits.
              </span>
              <span className="mt-2 flex flex-wrap gap-1.5">
                {(
                  [
                    [Ruler, "Site plan"],
                    [Camera, "Street view"],
                    [ImageIcon, "Rear garden"],
                    [ImageIcon, "Aerial"],
                  ] as const
                ).map(([Icon, label]) => (
                  <span
                    key={label}
                    className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-medium text-gray-700 ring-1 ring-gray-200 dark:bg-slate-700 dark:text-slate-200 dark:ring-slate-600"
                  >
                    <Icon size={11} /> {label}
                  </span>
                ))}
              </span>
            </span>
            <span className="shrink-0 rounded-xl bg-gray-900 px-3.5 py-2 text-xs font-semibold text-white group-hover:bg-gray-700 dark:bg-white dark:text-gray-900">
              Design &amp; render
            </span>
          </button>
        )}

        {open && (
          <div>
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4 dark:border-slate-700">
              <div>
                <p className="text-sm font-semibold text-gray-900 dark:text-white">Concept renderings</p>
                <p className="text-[11px] text-gray-500 dark:text-slate-400">Pick a design, check the plan, then generate each view.</p>
              </div>
              <button
                onClick={() => onOpenChange(false)}
                className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-600 dark:border-slate-600 dark:text-slate-300"
              >
                <ChevronUp size={14} /> Close
              </button>
            </div>
            <div className="p-5">
              <ConceptRenderings {...studio} onRenders={setRenders} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
