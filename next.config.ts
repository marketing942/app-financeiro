import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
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
