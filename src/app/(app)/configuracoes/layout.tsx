import { SettingsTabs } from "./settings-tabs";

export default function ConfiguracoesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <h1 className="text-2xl font-semibold tracking-tight">Configurações</h1>
      <SettingsTabs />
      {children}
    </div>
  );
}
