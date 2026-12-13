"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

const TABS = [
  { href: "/configuracoes", label: "Geral" },
  { href: "/configuracoes/contas", label: "Contas e Cartões" },
  { href: "/configuracoes/categorias", label: "Categorias" },
  { href: "/configuracoes/membros", label: "Membros e acessos" },
  { href: "/configuracoes/ia", label: "Conexões com IA" },
];

export function SettingsTabs() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Seções de configurações"
      className="flex flex-wrap gap-x-1 border-b"
    >
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={pathname === tab.href ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
            pathname === tab.href
              ? "border-primary text-foreground"
              : "text-muted-foreground hover:text-foreground border-transparent"
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
