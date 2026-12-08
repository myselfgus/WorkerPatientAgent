import { PATIENTS_PREFIX, isPatientId } from "./context";
import { fold } from "./patient-files";
import { ehTipoArquivo, type TipoArquivo } from "./arquivos";

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

/** Caminho para log sem o id do paciente nem o resto (que pode ter nomes de arquivo). */
export function logPath(pathname: string): string {
  return pathname.replace(/^\/(api\/patients|agents\/[^/]+)\/[^/]+(\/.*)?$/, (_, p: string, rest?: string) => `/${p}/:id${rest ? "/..." : ""}`);
}

export function contentTypeFor(rel: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(rel)?.[1].toLowerCase();
  return ext ? (CONTENT_TYPES[ext] ?? null) : null;
}

/** Caminho relativo seguro dentro de `patients/<id>/` (decodifica percent-encoding uma vez). */
export function parseFilePath(_id: string, rawPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (!rel || rel.includes("\\") || /[\u0000-\u001f]/.test(rel)) return null;
  if (rel.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  return contentTypeFor(rel) ? rel : null;
}

/** Chave de um documento gravado pelo wsk: patients/<id>/arquivos/<tipo>/AAAA-MM-DD-<nome>[-n].<ext> (src/arquivos.ts). */
export function documentKey(id: string, name: string, date: string, ext: "md" | "pdf" | "docx" | "pptx", n?: number, tipo: TipoArquivo = "outros"): string {
  if (!isPatientId(id)) throw new Error("id de paciente inválido");
  if (!ehTipoArquivo(tipo) || tipo === "enviados") throw new Error("tipo inválido");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("data inválida");
  if (n !== undefined && (!Number.isInteger(n) || n < 2)) throw new Error("sufixo inválido");
  const slug = fold(name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/g, "") || "documento";
  return `${PATIENTS_PREFIX}${id}/arquivos/${tipo}/${date}-${slug}${n ? `-${n}` : ""}.${ext}`;
}

function privateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** Expande IPv6 (já normalizado pelo parser de URL, sem colchetes) em 8 grupos. */
function ipv6Groups(h: string): number[] | null {
  const [head, tail, extra] = h.split("::");
  if (extra !== undefined) return null;
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const all = [...left, ...Array<string>(Math.max(fill, 0)).fill("0"), ...right].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => Number.isFinite(n)) ? all : null;
}

function privateIPv6(host: string): boolean {
  if (!host.startsWith("[")) return false;
  const g = ipv6Groups(host.slice(1, -1).toLowerCase());
  if (!g) return true;
  if (g.slice(0, 5).every((n) => n === 0)) return true; // ::/80: ::, ::1, IPv4-compatível, ::ffff:0:0/96
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64
  if (g[0] === 0x2002) return true; // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  return (g[0] & 0xffc0) === 0xfe80; // fe80::/10
}

const BLOCKED_SUFFIXES = [".localhost", ".exemplo.dev", ".workers.dev"];

/** URL http(s) pública que o navegador do WSK pode ler; null se for interna, privada ou tiver credenciais. */
export function isReadableUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "localhost" || host === "exemplo.dev") return null;
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return null;
  if (privateIPv4(host) || privateIPv6(host)) return null;
  return url;
}
