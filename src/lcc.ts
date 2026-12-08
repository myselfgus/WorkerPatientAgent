/**
 * LCC (LinguisticClinicalCorpus) — consulta terminológica oficial. Binding `LCC` → worker `lcc`, entrypoint `LccRPC`.
 * Ferramentas do PatientAgent para conferir CID-10, medicamentos, princípios ativos, posologia, interações,
 * normas de prescrição, protocolos e referência linguística. Respostas trazem `verdict` da base.
 */
import { tool } from "ai";
import { z } from "zod";

type Envelope = { verdict: string; domain: string; query: unknown; value?: unknown; results?: unknown[]; candidates?: unknown[]; reason?: string };
export interface LccRpc {
  status(): Promise<Record<string, unknown>>;
  cidVerificar(code: string): Promise<Envelope>;
  cidBuscar(query: string, limit?: number): Promise<Envelope>;
  medicamentoVerificar(nome: string): Promise<Envelope>;
  principioAtivo(nome: string): Promise<Envelope>;
  posologiaGet(a: { principio: string; cid?: string; populacao?: string }): Promise<Envelope>;
  posologiaConferir(a: { principio: string; dose_mg_dia: number; cid?: string; populacao?: string }): Promise<Envelope>;
  interacoesGet(a: { principio: string; com?: string }): Promise<Envelope>;
  interacoesPares(principios: string[]): Promise<Envelope>;
  normasGet(a: { principio?: string; lista?: string; tipo_receita?: string }): Promise<Envelope>;
  normasProduto(nome: string): Promise<Envelope>;
  protocolosGet(a: { cid?: string; condicao?: string; principio?: string }): Promise<Envelope>;
  verificarDocumento(texto: string, patientId?: string): Promise<Record<string, unknown>>;
  perguntar(pergunta: string, patientId?: string, sessionId?: string): Promise<Record<string, unknown>>;
  linguisticaLexico(termo: string, idioma?: string): Promise<Envelope>;
  linguisticaEquivalentes(termo: string, idioma?: string, para?: string[]): Promise<Envelope>;
}

export function lccPort(env: Env): LccRpc | null {
  const b = (env as unknown as { LCC?: unknown }).LCC;
  return b ? (b as LccRpc) : null;
}

const absent = { erro: "Binding LCC não configurado." };

export function lccTools(env: Env, patientId: string) {
  const p = () => lccPort(env);
  return {
    lcc_cid: tool({
      description: "LCC: confere um código CID-10 (ex.: F32.1) ou busca o código pela descrição. Use antes de afirmar qualquer CID.",
      inputSchema: z.object({ codigo: z.string().optional(), descricao: z.string().optional() }),
      execute: async ({ codigo, descricao }) => {
        const l = p(); if (!l) return absent;
        if (codigo) return l.cidVerificar(codigo);
        if (descricao) return l.cidBuscar(descricao, 10);
        return { erro: "Informe codigo ou descricao." };
      },
    }),
    lcc_medicamento: tool({
      description: "LCC: confere medicamento (nome comercial) ou princípio ativo na base Anvisa/DCB, com registros e controle especial.",
      inputSchema: z.object({ nome: z.string().min(2), tipo: z.enum(["comercial", "principio_ativo"]).optional() }),
      execute: async ({ nome, tipo }) => {
        const l = p(); if (!l) return absent;
        if (tipo === "principio_ativo") return l.principioAtivo(nome);
        const r = await l.medicamentoVerificar(nome);
        return r.verdict === "resolved" ? r : l.principioAtivo(nome);
      },
    }),
    lcc_posologia: tool({
      description: "LCC: regimes posológicos (PCDT) de um princípio ativo; com dose_mg_dia confere se a dose está na faixa.",
      inputSchema: z.object({ principio: z.string().min(2), dose_mg_dia: z.number().positive().optional(), cid: z.string().optional(), populacao: z.string().optional() }),
      execute: async ({ principio, dose_mg_dia, cid, populacao }) => {
        const l = p(); if (!l) return absent;
        return dose_mg_dia ? l.posologiaConferir({ principio, dose_mg_dia, cid, populacao }) : l.posologiaGet({ principio, cid, populacao });
      },
    }),
    lcc_interacoes: tool({
      description: "LCC: interações registradas de um princípio ativo, ou entre todos os pares de uma lista.",
      inputSchema: z.object({ principio: z.string().optional(), com: z.string().optional(), principios: z.array(z.string()).optional() }),
      execute: async ({ principio, com, principios }) => {
        const l = p(); if (!l) return absent;
        if (principios && principios.length > 1) return l.interacoesPares(principios);
        if (principio) return l.interacoesGet({ principio, com });
        return { erro: "Informe principio ou principios." };
      },
    }),
    lcc_normas_prescricao: tool({
      description: "LCC: lista de controle especial (Portaria 344/RDC), tipo de receita, regras e adendos para um princípio ativo ou produto.",
      inputSchema: z.object({ principio: z.string().optional(), produto: z.string().optional(), lista: z.string().optional() }),
      execute: async ({ principio, produto, lista }) => {
        const l = p(); if (!l) return absent;
        return produto ? l.normasProduto(produto) : l.normasGet({ principio, lista });
      },
    }),
    lcc_protocolos: tool({
      description: "LCC: fármacos preconizados em Protocolos Clínicos (PCDT) por CID, condição ou princípio ativo.",
      inputSchema: z.object({ cid: z.string().optional(), condicao: z.string().optional(), principio: z.string().optional() }),
      execute: async (a) => { const l = p(); if (!l) return absent; return l.protocolosGet(a); },
    }),
    lcc_verificar_texto: tool({
      description: "LCC: confere todas as menções (CID, medicamentos, princípios, doses) de um texto, ex.: um documento da pasta do paciente.",
      inputSchema: z.object({ texto: z.string().min(5).max(60000) }),
      execute: async ({ texto }) => { const l = p(); if (!l) return absent; return l.verificarDocumento(texto, patientId); },
    }),
    lcc_linguistica: tool({
      description: "LCC: léxico (OMW) de um termo e equivalentes em outros idiomas.",
      inputSchema: z.object({ termo: z.string().min(1), idioma: z.string().optional(), equivalentes_em: z.array(z.string()).optional() }),
      execute: async ({ termo, idioma, equivalentes_em }) => {
        const l = p(); if (!l) return absent;
        return equivalentes_em?.length ? l.linguisticaEquivalentes(termo, idioma ?? "pt", equivalentes_em) : l.linguisticaLexico(termo, idioma ?? "pt");
      },
    }),
  };
}
