import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Relatórios foi incorporado ao Dashboard; links e favoritos antigos (e o
  // alerta de caixa negativo gravado no banco) continuam funcionando.
  async redirects() {
    return [
      {
        source: "/relatorios",
        destination: "/?visao=relatorios",
        permanent: false,
      },
      // Estas telas passaram para dentro de Configurações.
      ...["contas", "categorias", "membros"].map((page) => ({
        source: `/${page}`,
        destination: `/configuracoes/${page}`,
        permanent: false,
      })),
    ];
  },
  experimental: {
    // Telas já visitadas reabrem instantaneamente por 30s no navegador
    // (voltar/avançar e menus). Toda mutação (server action com
    // revalidatePath) invalida esse cache, então os dados não ficam velhos.
    staleTimes: {
      dynamic: 30,
      static: 300,
    },
    // Importa só o que é usado das bibliotecas grandes (bundle menor).
    optimizePackageImports: ["recharts", "date-fns"],
  },
};

export default nextConfig;
