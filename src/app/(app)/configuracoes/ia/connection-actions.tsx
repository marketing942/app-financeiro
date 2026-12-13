"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Loader2, Unplug } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { disconnectAiConnection } from "@/server/ai/actions";

export function CopyAddressButton({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      toast.error("Não foi possível copiar. Selecione e copie o endereço.");
      return;
    }
    setCopied(true);
    toast.success("Endereço copiado.");
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Button type="button" onClick={copy}>
      {copied ? (
        <Check className="size-4" aria-hidden="true" />
      ) : (
        <Copy className="size-4" aria-hidden="true" />
      )}
      Copiar
    </Button>
  );
}

export function DisconnectButton({
  connectionId,
  name,
  label = "Desconectar",
}: {
  connectionId: string;
  name: string;
  label?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function disconnect() {
    if (!window.confirm(`Desconectar "${name}"? Ela perde o acesso na hora.`)) {
      return;
    }
    startTransition(async () => {
      const result = await disconnectAiConnection(connectionId);
      if ("error" in result) toast.error(result.error);
      else toast.success("IA desconectada.");
      router.refresh();
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={disconnect}
      disabled={isPending}
      aria-label={`${label}: ${name}`}
    >
      {isPending ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Unplug className="size-3.5" aria-hidden="true" />
      )}
      {label}
    </Button>
  );
}
