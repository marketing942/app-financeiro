// Períodos do Dashboard em granularidade mensal ("yyyy-MM"), a mesma das
// agregações do banco.

import { formatMonthBR } from "./labels";

export type Period = { de: string; ate: string };

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthIndex(month: string): number {
  const [year, m] = month.split("-").map(Number);
  return year * 12 + (m - 1);
}

export function shiftMonth(month: string, delta: number): string {
  const total = monthIndex(month) + delta;
  const year = Math.floor(total / 12);
  return `${year}-${String((total % 12) + 1).padStart(2, "0")}`;
}

// Lê ?de&ate (ou o antigo ?mes); entradas inválidas caem no mês atual e uma
// faixa invertida é reordenada.
export function resolvePeriod(
  params: { de?: string; ate?: string; mes?: string },
  currentMonth: string
): Period {
  const valid = (value?: string) =>
    value && MONTH_RE.test(value) ? value : undefined;
  const de = valid(params.de) ?? valid(params.mes) ?? currentMonth;
  const ate = valid(params.ate) ?? de;
  return de <= ate ? { de, ate } : { de: ate, ate: de };
}

export function periodLength({ de, ate }: Period): number {
  return monthIndex(ate) - monthIndex(de) + 1;
}

// Anda para trás/frente pelo tamanho do próprio período.
export function stepPeriod(period: Period, direction: 1 | -1): Period {
  const delta = periodLength(period) * direction;
  return {
    de: shiftMonth(period.de, delta),
    ate: shiftMonth(period.ate, delta),
  };
}

export function periodPresets(currentMonth: string) {
  const year = currentMonth.slice(0, 4);
  const previous = shiftMonth(currentMonth, -1);
  return [
    { label: "Este mês", de: currentMonth, ate: currentMonth },
    { label: "Mês passado", de: previous, ate: previous },
    { label: "Este ano", de: `${year}-01`, ate: `${year}-12` },
    {
      label: "Últimos 12 meses",
      de: shiftMonth(currentMonth, -11),
      ate: currentMonth,
    },
  ];
}

export function periodTitle({ de, ate }: Period): string {
  if (de === ate) return formatMonthBR(de);
  const year = de.slice(0, 4);
  if (de === `${year}-01` && ate === `${year}-12`) return `Ano de ${year}`;
  return `${formatMonthBR(de)} a ${formatMonthBR(ate)}`;
}
