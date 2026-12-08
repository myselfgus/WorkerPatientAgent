export const PATIENTS_PREFIX = "patients/";

const TEXT_EXT = /\.(md|txt|json)$/i;
const SKIP = /(^|\/)(status\.json|normalization-report\.json|transcript\.json|transcript-gemini\.json|\.keep)$/i;
const SESSION_DIR = /^\d{4}-\d{2}-\d{2}/;

export function patientLabel(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// Um id de paciente é um único segmento de pasta: sem "/", sem "..", sem controle.
export function isPatientId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

/**
 * Escolhe, em ordem, os arquivos de texto de uma pasta de paciente:
 * MEMORY.md e arquivos da raiz, depois documentos/análises, depois um transcript por sessão
 * (a revisão normalizada mais recente; senão transcript.txt; senão transcript-gemini.txt; senão outros .txt/.md).
 */
export function selectContextKeys(id: string, keys: string[]): { keys: string[]; sessions: number } {
  const base = `${PATIENTS_PREFIX}${id}/`;
  const head: string[] = [];
  const extras: string[] = [];
  const sessions = new Map<string, { normalized: string[]; plain?: string; gemini?: string; others: string[] }>();

  for (const key of keys) {
    if (!key.startsWith(base)) continue;
    const rel = key.slice(base.length);
    const parts = rel.split("/");

    if (parts[0] === ".agents") {
      if (rel === ".agents/MEMORY.md") head.push(rel);
      continue;
    }
    if (!TEXT_EXT.test(rel) || SKIP.test(rel)) continue;
    if (parts.length === 1) {
      head.push(rel);
      continue;
    }
    if (SESSION_DIR.test(parts[0])) {
      const s = sessions.get(parts[0]) ?? { normalized: [], others: [] };
      sessions.set(parts[0], s);
      const name = parts[parts.length - 1];
      if (parts[1] === "normalization-revisions" && name === "transcript.txt") s.normalized.push(rel);
      else if (parts.length === 2 && name === "transcript.txt") s.plain = rel;
      else if (parts.length === 2 && name === "transcript-gemini.txt") s.gemini = rel;
      else if (parts.length === 2 && /\.(txt|md)$/i.test(name)) s.others.push(rel);
      continue;
    }
    extras.push(rel);
  }

  const transcripts = [...sessions.keys()].sort().flatMap((date) => {
    const s = sessions.get(date)!;
    const best = s.normalized.sort().at(-1) ?? s.plain ?? s.gemini;
    return best ? [best] : s.others.sort();
  });

  return {
    keys: [...head.sort(), ...extras.sort(), ...transcripts].map((rel) => base + rel),
    sessions: sessions.size,
  };
}

export async function listPatients(bucket: R2Bucket): Promise<{ id: string; label: string }[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: PATIENTS_PREFIX, delimiter: "/", cursor, limit: 1000 });
    ids.push(...page.delimitedPrefixes.map((p) => p.slice(PATIENTS_PREFIX.length).replace(/\/$/, "")));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return ids
    .filter(isPatientId)
    .map((id) => ({ id, label: patientLabel(id) }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}
