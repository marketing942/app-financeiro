import { redirect } from "next/navigation";

import { getSessionUser } from "@/lib/supabase/server";
import { getActiveWorkspace } from "@/server/workspaces/queries";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { AppHeader } from "@/components/layout/app-header";

export default async function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Defesa em profundidade: o proxy já protege, mas o layout revalida.
  // Sessão e workspace em paralelo (ambos memorizados por requisição — a
  // página reaproveita o mesmo resultado sem nova consulta).
  const [user, { active, all }] = await Promise.all([
    getSessionUser(),
    getActiveWorkspace(),
  ]);

  if (!user) {
    redirect("/login");
  }

  return (
    <div className="flex min-h-svh flex-col">
      <AppSidebar />
      <div className="flex flex-1 flex-col md:pl-60">
        <AppHeader
          userName={user.fullName}
          userEmail={user.email}
          activeWorkspace={active}
          workspaces={all}
        />
        <main className="flex flex-1 flex-col p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
