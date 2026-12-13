// Para onde o login de uma IA pode voltar. Qualquer programa consegue se
// registrar com o nome "Claude"; o endereço de retorno é o que não se falsifica.
const WEB_HOSTS = [
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "chat.openai.com",
  "agent.meta.ai", // Muse (Meta)
];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export type RedirectCheck = {
  allowed: boolean;
  // Nome para mostrar à pessoa.
  host: string;
  local: boolean;
};

export function checkRedirect(
  redirectUri: string,
  // Domínios extras, separados por vírgula (AI_ALLOWED_REDIRECT_HOSTS).
  extra: string = process.env.AI_ALLOWED_REDIRECT_HOSTS ?? ""
): RedirectCheck {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return { allowed: false, host: redirectUri, local: false };
  }
  const local = LOCAL_HOSTS.includes(url.hostname);
  const extras = extra
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const allowed = local
    ? url.protocol === "http:" || url.protocol === "https:"
    : url.protocol === "https:" &&
      [...WEB_HOSTS, ...extras].includes(url.hostname);
  return { allowed, host: url.host || url.protocol, local };
}
