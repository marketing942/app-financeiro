"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";

import {
  periodPresets,
  periodTitle,
  stepPeriod,
  type Period,
} from "@/lib/finance/period";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function PeriodBar({
  de,
  ate,
  view,
  currentMonth,
}: Period & { view: string; currentMonth: string }) {
  const router = useRouter();
  const presets = periodPresets(currentMonth);
  const isPreset = presets.some((p) => p.de === de && p.ate === ate);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState(de);
  const [to, setTo] = useState(ate);

  const href = (period: Period) =>
    `/?visao=${view}&de=${period.de}&ate=${period.ate}`;

  const chip = (active: boolean) =>
    cn(
      "rounded-full border px-3 py-1 text-sm whitespace-nowrap transition-colors",
      active
        ? "border-primary bg-primary text-primary-foreground"
        : "text-muted-foreground hover:bg-muted hover:text-foreground"
    );

  return (
    <div className="flex flex-col gap-3 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" className="size-8" asChild>
            <Link
              href={href(stepPeriod({ de, ate }, -1))}
              aria-label="Período anterior"
            >
              <ChevronLeft />
            </Link>
          </Button>
          <span className="min-w-44 px-1 text-center text-sm font-medium first-letter:uppercase">
            {periodTitle({ de, ate })}
          </span>
          <Button variant="outline" size="icon" className="size-8" asChild>
            <Link
              href={href(stepPeriod({ de, ate }, 1))}
              aria-label="Próximo período"
            >
              <ChevronRight />
            </Link>
          </Button>
        </div>

        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label="Atalhos de período"
        >
          {presets.map((preset) => {
            const active = preset.de === de && preset.ate === ate;
            return (
              <Link
                key={preset.label}
                href={href(preset)}
                aria-current={active ? "true" : undefined}
                className={chip(active)}
              >
                {preset.label}
              </Link>
            );
          })}
          <button
            type="button"
            className={cn(chip(!isPreset), "flex items-center gap-1.5")}
            aria-expanded={custom}
            onClick={() => {
              setFrom(de);
              setTo(ate);
              setCustom((v) => !v);
            }}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            Escolher meses
          </button>
        </div>
      </div>

      {custom && (
        <form
          className="bg-card flex flex-wrap items-end gap-3 self-end rounded-lg border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!from || !to) return;
            setCustom(false);
            router.push(
              href(from <= to ? { de: from, ate: to } : { de: to, ate: from })
            );
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="period-from" className="text-xs">
              De
            </Label>
            <Input
              id="period-from"
              type="month"
              className="h-8 w-40"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="period-to" className="text-xs">
              Até
            </Label>
            <Input
              id="period-to"
              type="month"
              className="h-8 w-40"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <Button type="submit" size="sm">
            Aplicar
          </Button>
        </form>
      )}
    </div>
  );
}
