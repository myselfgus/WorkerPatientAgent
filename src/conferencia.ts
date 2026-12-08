/**
 * Conferência periódica da pasta do paciente. O PatientAgent olha patients/<slug>/, vê o que cada
 * consulta tem (áudio, transcrição, documentação) e distribui o que falta: áudio sem transcrição vai
 * para o WTM (que também dispara o WSM); transcrição sem documentação vai para o WSM — a fonte
 * do WSM é sempre a transcrição, nunca o áudio.
 *
 * Só age sozinho em consultas recentes; nas antigas, só conta o que falta.
 */
import { PATIENTS_PREFIX } from "./context";

const AUDIO = /\.(m4a|mp4|aac|mp3|mpeg|mpga|wav|ogg|oga|opus|webm|flac|aiff|aif)$/i;
const CONSULTA_DIR = /^(\d{4}-\d{2}-\d{2})/;

/** Dias para trás em que a conferência age sozinha. */
export const DIAS_RECENTES = 7;
/** Vezes que a conferência tenta sozinha a mesma coisa na mesma consulta. */
export const MAX_TENTATIVAS = 2;
/** Janela em que um arquivo em <consulta>/wsm/ sem manifest.json conta como documentação em andamento. */
export const EM_ANDAMENTO_MS = 3 * 60 * 60 * 1000;

export interface ConsultaEstado {
  consulta: string;
  /** Chaves R2 dos áudios na raiz da pasta da consulta. Áudios de mesmo tamanho contam como um só (cópia). */
  audios: string[];
  /** Quantos áudios da pasta eram cópia (mesmo tamanho de outro). */
  copias: number;
  /** Chave R2 da transcrição (a do WTM, quando existe; senão um texto na raiz da consulta). */
  transcricao: string | null;
  /** Há documentação do WSM pronta (wsm/manifest.json). */
  documentacao: boolean;
  /** O WSM está gerando a documentação: há arquivo em <consulta>/wsm/ gravado há menos de EM_ANDAMENTO_MS e o manifest.json ainda não existe. */
  documentando: boolean;
}

/** Resultado de uma conferência da pasta. */
export interface Conferencia {
  quando: string;
  consultas: number;
  /** O que a conferência fez sozinha. */
  feito: string[];
  pendencias: string[];
  antigas: { semTranscricao: number; semDocumentacao: number };
  registradasNaMemoria: number;
}

export interface Plano {
  transcrever: { consulta: string; audioKey: string }[];
  documentar: { consulta: string; sourceKey: string }[];
  /** O que precisa de você: a conferência não resolve sozinha. */
  pendencias: string[];
  /** Consultas antigas com falta (só contagem; a conferência não age nelas). */
  antigas: { semTranscricao: number; semDocumentacao: number };
}

/** O que cada consulta da pasta tem, em ordem cronológica. */
export function consultasDaPasta(slug: string, objetos: (string | { key: string; size: number; uploaded?: Date })[]): ConsultaEstado[] {
  const base = `${PATIENTS_PREFIX}${slug}/`;
  const map = new Map<string, ConsultaEstado & { wtm: string | null; texto: string | null; wsmArquivos: number; wsmUpload: Date | null; tamanhos: Map<string, number> }>();
  for (const o of objetos) {
    const key = typeof o === "string" ? o : o.key;
    const size = typeof o === "string" ? -1 : o.size;
    const uploaded = typeof o === "string" ? null : (o.uploaded ?? null);
    if (!key.startsWith(base)) continue;
    const parts = key.slice(base.length).split("/");
    const dir = parts[0];
    if (parts.length < 2 || !CONSULTA_DIR.test(dir)) continue;
    const c = map.get(dir) ?? { consulta: dir, audios: [], copias: 0, transcricao: null, documentacao: false, documentando: false, wtm: null, texto: null, wsmArquivos: 0, wsmUpload: null, tamanhos: new Map<string, number>() };
    map.set(dir, c);
    const name = parts[parts.length - 1];
    if (parts.length === 2 && AUDIO.test(name)) (c.audios.push(key), c.tamanhos.set(key, size));
    else if (parts.length === 3 && parts[1] === "wtm" && name === "transcricao.txt") c.wtm = key;
    else if (parts.length === 2 && /\.txt$/i.test(name)) c.texto ??= key;
    else if (parts[1] === "normalization-revisions" && name === "transcript.txt") c.texto ??= key;
    else if (parts.length === 3 && parts[1] === "wsm") {
      if (name === "manifest.json") c.documentacao = true;
      else {
        c.wsmArquivos += 1;
        if (uploaded && (!c.wsmUpload || uploaded > c.wsmUpload)) c.wsmUpload = uploaded;
      }
    }
  }
  return [...map.values()]
    .sort((a, b) => a.consulta.localeCompare(b.consulta))
    .map(({ wtm, texto, wsmArquivos, wsmUpload, tamanhos, ...c }) => {
      // Mesmo tamanho = mesmo áudio enviado duas vezes: fica o primeiro pelo nome.
      const vistos = new Set<number>();
      const unicos = c.audios.sort().filter((k) => {
        const size = tamanhos.get(k) ?? -1;
        if (size >= 0 && vistos.has(size)) return false;
        if (size >= 0) vistos.add(size);
        return true;
      });
      // Sem manifest.json, arquivo recente em wsm/ = o WSM ainda está gerando. Arquivo mais velho
      // que EM_ANDAMENTO_MS é run que falhou: volta a ser falta de documentação.
      const emAndamento = !c.documentacao && wsmArquivos > 0 && !!wsmUpload && Date.now() - wsmUpload.getTime() < EM_ANDAMENTO_MS;
      return { ...c, audios: unicos, copias: c.audios.length - unicos.length, transcricao: wtm ?? texto, documentando: emAndamento };
    });
}

function diasAtras(consulta: string, hoje: string): number {
  const d = CONSULTA_DIR.exec(consulta)?.[1];
  if (!d) return Number.POSITIVE_INFINITY;
  return Math.round((Date.parse(`${hoje}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
}

/**
 * Decide o que a conferência faz sozinha. `tentativas` conta o que já foi tentado
 * ("transcrever:<consulta>", "documentar:<consulta>").
 */
export function planejar(estados: ConsultaEstado[], hoje: string, tentativas: Record<string, number> = {}): Plano {
  const plano: Plano = { transcrever: [], documentar: [], pendencias: [], antigas: { semTranscricao: 0, semDocumentacao: 0 } };
  for (const c of estados) {
    const faltaTranscricao = c.audios.length > 0 && !c.transcricao;
    const faltaDocumentacao = !!c.transcricao && !c.documentacao && !c.documentando;
    if (!faltaTranscricao && !faltaDocumentacao) continue;
    const idade = diasAtras(c.consulta, hoje);
    if (idade > DIAS_RECENTES || idade < 0) {
      if (faltaTranscricao) plano.antigas.semTranscricao += 1;
      else plano.antigas.semDocumentacao += 1;
      continue;
    }
    if (faltaTranscricao && c.audios.length > 1) {
      plano.pendencias.push(`${c.consulta}: há ${c.audios.length} áudios de tamanhos diferentes na pasta. Precisam ser unidos num só antes de transcrever; ainda não faço essa união sozinho.`);
      continue;
    }
    const kind = faltaTranscricao ? "transcrever" : "documentar";
    if ((tentativas[`${kind}:${c.consulta}`] ?? 0) >= MAX_TENTATIVAS) {
      plano.pendencias.push(`${c.consulta}: já tentei ${MAX_TENTATIVAS} vezes ${kind === "transcrever" ? "transcrever" : "gerar a documentação"} e continua faltando.`);
      continue;
    }
    // O WSM trabalha só com a transcrição: transcrever pelo WTM já dispara o WSM quando termina;
    // documentar direto só quando a transcrição existe e o WSM ainda não está gerando (wsm/ sem manifest.json).
    if (faltaTranscricao) plano.transcrever.push({ consulta: c.consulta, audioKey: c.audios[0]! });
    else plano.documentar.push({ consulta: c.consulta, sourceKey: c.transcricao! });
  }
  return plano;
}

/** Resumo de uma consulta para comparar com a conferência anterior ("a1 t1 d0"): d1 = documentação pronta, d2 = WSM gerando. */
export function marca(c: ConsultaEstado): string {
  return `a${c.audios.length} t${c.transcricao ? 1 : 0} d${c.documentacao ? 1 : c.documentando ? 2 : 0}`;
}

/** A consulta está dentro dos dias em que a conferência age sozinha. */
export function recente(consulta: string, hoje: string): boolean {
  const idade = diasAtras(consulta, hoje);
  return idade >= 0 && idade <= DIAS_RECENTES;
}

/** Linha que o PatientAgent grava na própria memória quando a consulta muda. */
export function notaDaConsulta(slug: string, c: ConsultaEstado): string {
  const partes = [
    c.audios.length ? `áudio na pasta (${c.audios.length})` : "sem áudio",
    c.transcricao ? `transcrição em ${c.transcricao}` : "sem transcrição",
    c.documentacao
      ? `documentação do WSM em ${PATIENTS_PREFIX}${slug}/${c.consulta}/wsm/`
      : c.documentando
        ? `documentação do WSM em andamento (${c.consulta}/wsm/ ainda sem manifest.json)`
        : "sem documentação do WSM",
  ];
  return `Pasta do paciente, consulta ${c.consulta}: ${partes.join("; ")}. (registro da conferência automática da pasta)`;
}

/** Pacientes cuja pasta teve arquivo novo ou alterado desde `desde`. */
export async function pastasAlteradas(bucket: R2Bucket, desde: number): Promise<string[]> {
  const changed = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: PATIENTS_PREFIX, cursor, limit: 1000 });
    for (const o of page.objects) {
      if (o.uploaded.getTime() < desde) continue;
      const slug = o.key.slice(PATIENTS_PREFIX.length).split("/")[0];
      if (slug) changed.add(slug);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return [...changed].sort();
}
