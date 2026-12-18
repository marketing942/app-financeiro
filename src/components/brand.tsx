import Image from "next/image";

import { cn } from "@/lib/utils";

// Logos do Grupo Mota em vetor (public/logos): azul no tema claro, branca no escuro.
function Logo({
  file,
  width,
  height,
  className,
}: {
  file: "grupo-mota" | "grupo-mota-simbolo";
  width: number;
  height: number;
  className?: string;
}) {
  const props = { width, height, unoptimized: true, loading: "eager" as const };
  return (
    <>
      <Image
        {...props}
        src={`/logos/${file}-azul.svg`}
        alt="Grupo Mota"
        className={cn("dark:hidden", className)}
      />
      <Image
        {...props}
        src={`/logos/${file}.svg`}
        alt="Grupo Mota"
        className={cn("hidden dark:block", className)}
      />
    </>
  );
}

/** Marca dentro do sistema: só o símbolo ao lado do nome, para não roubar espaço. */
export function Brand({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Logo
        file="grupo-mota-simbolo"
        width={3000}
        height={3000}
        className="size-8 shrink-0"
      />
      <span className="text-base leading-tight font-semibold tracking-tight">
        Domínio Financeiro
      </span>
    </div>
  );
}

/** Logo completa do Grupo Mota: usada apenas nas telas de entrada. */
export function LoginBrand() {
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-4">
      <Logo
        file="grupo-mota"
        width={873}
        height={225}
        className="h-auto w-full max-w-[280px]"
      />
      <span className="text-muted-foreground text-sm font-semibold tracking-[0.2em] uppercase">
        Domínio Financeiro
      </span>
    </div>
  );
}
