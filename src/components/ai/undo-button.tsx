"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { undoAiAction } from "@/server/ai/actions";

export function UndoAiButton({
  actionId,
  label,
}: {
  actionId: string;
  // O que será desfeito, para quem usa leitor de tela.
  label: string;
}) {
  const router = useRouter();
  const [done, setDone] = useState(false);
  const [isPending, startTransition] = useTransition();

  function undo() {
    startTransition(async () => {
      const result = await undoAiAction(actionId);
      if ("error" in result) {
        toast.error(result.error);
      } else {
        setDone(true);
        toast.success("Alteração desfeita.");
        router.refresh();
      }
    });
  }

  if (done) {
    return <span className="text-muted-foreground text-xs">Desfeita</span>;
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={undo}
      disabled={isPending}
      aria-label={`Desfazer: ${label}`}
    >
      {isPending ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Undo2 className="size-3.5" aria-hidden="true" />
      )}
      Desfazer
    </Button>
  );
}
