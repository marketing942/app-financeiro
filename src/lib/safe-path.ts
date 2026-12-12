// Apenas caminhos internos são destinos válidos depois de login, cadastro ou
// links de e-mail.
export function safeInternalPath(path: string | null | undefined): string {
  // Barra invertida e controles são lidos pelo navegador como "//host".
  if (!path || !path.startsWith("/") || path.startsWith("//")) return "/";
  if (/[\\\u0000-\u001f]/.test(path)) return "/";
  return path;
}
