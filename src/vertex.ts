// Gemini no Vertex AI (aiplatform.googleapis.com), chamado como no dr-doctor:
// mesmo endereço /v1/projects/{projeto}/locations/global/publishers/google/models/{modelo}:generateContent,
// mesma autenticação (segredo GEMINI_API_KEY do Secrets Store) e mesma pesquisa na web.
import { createGoogleGenerativeAI, google as googleGemini } from "@ai-sdk/google";
import type { LanguageModel, ToolSet } from "ai";

const BASE_PADRAO = "https://aiplatform.googleapis.com";
const PROJETO_PADRAO = "zerozero44";
const MODELO_PADRAO = "gemini-4-neon";

/** Conta de serviço (JSON) → access token OAuth. Igual ao dr-doctor. */
export async function oauthDeContaDeServico(json: string): Promise<string> {
  const sa = JSON.parse(json) as { client_email: string; private_key: string; token_uri?: string };
  const agora = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const cab = enc({ alg: "RS256", typ: "JWT" });
  const corpo = enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: sa.token_uri ?? "https://oauth2.googleapis.com/token",
    iat: agora,
    exp: agora + 3600,
  });
  const pem = sa.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${cab}.${corpo}`)));
  let s = "";
  for (const b of sig) s += String.fromCharCode(b);
  const jwt = `${cab}.${corpo}.${btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  const res = await fetch(sa.token_uri ?? "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const j = (await res.json()) as { access_token?: string; error_description?: string };
  if (!j.access_token) throw new Error(`OAuth Google: ${j.error_description ?? res.status}`);
  return j.access_token;
}

/** Cabeçalhos do Gemini a partir do segredo GEMINI_API_KEY (conta de serviço, AI Gateway, token ou chave). Igual ao dr-doctor. */
export async function autenticacao(env: Env): Promise<Record<string, string>> {
  const k = (await env.GEMINI_API_KEY.get()).trim();
  if (k.startsWith("{")) return { Authorization: `Bearer ${await oauthDeContaDeServico(k)}` };
  if (k.startsWith("cfut_")) return { "cf-aig-authorization": `Bearer ${k}` };
  if (k.startsWith("ya29.")) return { Authorization: `Bearer ${k}` };
  return { "x-goog-api-key": k };
}

/** Raiz dos publishers do Gemini no Vertex para o projeto do env. */
export function baseDoGemini(env: Env): string {
  const base = (env.GEMINI_API_BASE || BASE_PADRAO).replace(/\/+$/, "");
  const projeto = env.GCP_PROJECT_ID || PROJETO_PADRAO;
  return `${base}/v1/projects/${projeto}/locations/global/publishers/google`;
}

/** Endereço do generateContent/streamGenerateContent no Vertex, como no dr-doctor. */
export function endereco(
  env: Env,
  metodo: "generateContent" | "streamGenerateContent",
  reserva = false,
  modeloPedido?: string,
): { url: string; modelo: string } {
  const modelo = ((reserva ? env.GEMINI_MODEL_RESERVA : modeloPedido || env.GEMINI_MODEL) || MODELO_PADRAO).replace(/^models\//, "");
  const sse = metodo === "streamGenerateContent" ? "?alt=sse" : "";
  return { url: `${baseDoGemini(env)}/models/${modelo}:${metodo}${sse}`, modelo };
}

/**
 * Modelo do Gemini no Vertex para o AI SDK (Think e /api/ask). O endereço é o mesmo de
 * `endereco()` e a autenticação é a de `autenticacao()`; sem AI Gateway e sem AI Studio.
 */
export function criarModeloGemini(env: Env, modeloPedido?: string, reserva = false): LanguageModel {
  const { modelo } = endereco(env, "generateContent", reserva, modeloPedido);
  const google = createGoogleGenerativeAI({
    apiKey: "sem-chave", // a chave real vai nos cabeçalhos de autenticacao()
    baseURL: baseDoGemini(env),
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("x-goog-api-key");
      for (const [nome, valor] of Object.entries(await autenticacao(env))) headers.set(nome, valor);
      return fetch(url, { ...init, headers });
    },
  });
  // getModelPath() mantém o id como veio: o caminho fica .../publishers/google/models/{modelo}:generateContent.
  return google(`models/${modelo}`);
}

/**
 * Pesquisa na web do Gemini: tools [{ googleSearch: {} }, { urlContext: {} }], como no dr-doctor.
 * O @ai-sdk/google traz a própria cópia de @ai-sdk/provider-utils, então as ferramentas executadas
 * pelo provedor não batem com o ToolSet do pacote `ai` na checagem de tipos (só nela).
 */
export function ferramentasDePesquisaGemini(): ToolSet {
  return {
    google_search: googleGemini.tools.googleSearch({}),
    url_context: googleGemini.tools.urlContext({}),
  } as unknown as ToolSet;
}
