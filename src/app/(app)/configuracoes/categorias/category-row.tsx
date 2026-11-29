"use client";

import { createElement, useTransition } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp } from "lucide-react";
import { toast } from "sonner";

import {
  deleteCategory,
  reorderCategory,
  setCategoryArchived,
} from "@/server/categories/actions";
import type { Category } from "@/server/categories/queries";
import { getIcon } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { CategoryDialog } from "./category-dialog";

export function CategoryRow({
  category,
  canEdit,
}: {
  category: Category;
  canEdit: boolean;
}) {
  const [isPending, startTransition] = useTransition();

  const archived = !!category.archivedAt;

  function toggleArchive() {
    startTransition(async () => {
      const result = await setCategoryArchived(
        { categoryId: category.id },
        !archived
      );
      if ("error" in result) toast.error(result.error);
    });
  }

  function move(direction: "up" | "down") {
    startTransition(async () => {
      const result = await reorderCategory({
        categoryId: category.id,
        direction,
      });
      if ("error" in result) toast.error(result.error);
    });
  }

  return (
    <Card className={archived ? "opacity-70" : undefined}>
      <CardContent className="flex flex-col gap-2 py-1">
        <div className="flex items-center gap-2">
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: (category.color ?? "#64748b") + "22",
              color: category.color ?? "inherit",
            }}
          >
            {createElement(getIcon(category.icon), {
              className: "size-4",
              "aria-hidden": true,
            })}
          </span>
          <span className="flex-1 truncate font-medium">{category.name}</span>
          {archived && <Badge variant="secondary">Arquivada</Badge>}
          {canEdit && (
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={() => move("up")}
                disabled={isPending}
                aria-label={`Mover ${category.name} para cima`}
              >
                <ArrowUp className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={() => move("down")}
                disabled={isPending}
                aria-label={`Mover ${category.name} para baixo`}
              >
                <ArrowDown className="size-3.5" />
              </Button>
              <CategoryDialog kind={category.kind} category={category} />
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleArchive}
                disabled={isPending}
                aria-label={
                  archived
                    ? `Reativar categoria ${category.name}`
                    : `Arquivar categoria ${category.name}`
                }
              >
                {archived ? <ArchiveRestore /> : <Archive />}
              </Button>
              <ConfirmDeleteButton
                ariaLabel={`Excluir categoria ${category.name}`}
                title={`Excluir categoria “${category.name}”?`}
                description="Exclui a categoria definitivamente. Só é possível se não houver lançamentos vinculados — caso contrário, arquive."
                successMessage="Categoria excluída."
                onConfirm={() => deleteCategory({ categoryId: category.id })}
              />
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
