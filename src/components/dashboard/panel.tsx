import type { ReactNode } from "react";
import Link from "next/link";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

// Card padrão do Dashboard: título, descrição opcional e link para a página.
export function Panel({
  title,
  description,
  href,
  linkLabel,
  className,
  children,
}: {
  title: string;
  description?: string;
  href?: string;
  linkLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={`min-w-0 ${className ?? ""}`}>
      <CardHeader>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle className="text-base">{title}</CardTitle>
          {href && (
            <Link
              href={href}
              className="text-primary text-sm underline-offset-4 hover:underline print:hidden"
            >
              {linkLabel}
            </Link>
          )}
        </div>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

// Barra de proporção apenas para desenho (nenhum valor é calculado aqui).
export function Meter({
  value,
  max,
  label,
  className = "bg-primary",
}: {
  value: string;
  max: string;
  label: string;
  className?: string;
}) {
  const pct =
    Number(max) > 0
      ? Math.min(100, (Number(value) / Number(max)) * 100)
      : Number(value) > 0
        ? 100
        : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="bg-muted h-1.5 w-full overflow-hidden rounded-full"
    >
      <div
        className={`h-full rounded-full ${className}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
