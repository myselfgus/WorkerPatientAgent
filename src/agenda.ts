/**
 * Agenda e pagamento do paciente (dr-agenda, RPC AgendaRPC, binding AGENDA).
 * O PatientAgent lê sozinho; tudo o que altera — criar, remarcar, confirmar ou cancelar horário, gerar
 * link de pagamento, liberar ou bloquear a sala, enviar convite — só roda depois que o médico confirma
 * na conversa (needsApproval).
 */
import { tool } from "ai";
import { z } from "zod";

import { patientLabel } from "./context";
import { type ClientesRpc, binding, sameName, wtmSlug } from "./siblings";

interface Appointment {
  id: string;
  title: string;
  person_name: string;
  user_id?: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  visit_kind?: string;
  modality?: string;
  payment_status?: string;
  amount_label?: string;
  pay_provider_label?: string;
  pay_url?: string | null;
  patient_url?: string | null;
  patient_can_join?: boolean;
  notes?: string;
}

export interface AgendaRpc {
  listAppointments(opts?: { from?: string; to?: string }): Promise<Appointment[]>;
  getAppointment(id: string): Promise<Appointment | null>;
  createAppointment(input: Record<string, unknown>): Promise<unknown>;
  updateAppointment(id: string, input: Record<string, unknown>): Promise<Appointment | null>;
  checkout(id: string): Promise<unknown>;
  syncPayment(id: string): Promise<unknown>;
  unlock(id: string, reason?: string): Promise<unknown>;
  lock(id: string): Promise<unknown>;
  sendEmail(id: string, personEmail?: string): Promise<unknown>;
}

const failure = (err: unknown) => ({ erro: `Agenda: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

function view(a: Appointment) {
  return {
    id: a.id,
    titulo: a.title,
    nome: a.person_name,
    inicio: a.starts_at,
    fim: a.ends_at,
    status: a.status,
    tipo: a.visit_kind ?? null,
    modalidade: a.modality ?? null,
    pagamento: a.payment_status ?? null,
    valor: a.amount_label ?? null,
    meioDePagamento: a.pay_provider_label ?? null,
    linkDePagamento: a.pay_url ?? null,
    linkDaSala: a.patient_url ?? null,
    salaLiberada: a.patient_can_join ?? null,
    observacoes: a.notes ?? "",
  };
}

export function agendaTools(env: Env, slug: string) {
  const agenda = () => binding<AgendaRpc>(env, "AGENDA");

  /** Cadastro deste paciente (o nome da pasta é o nome do cadastro). */
  const cadastro = async (): Promise<{ userId: string | null; nome: string }> => {
    const clientes = binding<ClientesRpc>(env, "CLIENTES");
    const hit = clientes ? (await clientes.search(slug).catch(() => [])).find((c) => c.slug === slug && c.userId) : undefined;
    return { userId: hit?.userId ?? null, nome: hit?.nome ?? patientLabel(slug) };
  };

  /** O horário é deste paciente: mesmo cadastro, ou mesmo nome. */
  const mine = (a: Appointment, userId: string | null) => (!!userId && a.user_id === userId) || wtmSlug(a.person_name || a.title) === slug;
  const alike = (a: Appointment) => sameName(wtmSlug(a.person_name || a.title), slug);

  const owned = async (rpc: AgendaRpc, id: string): Promise<Appointment | { erro: string }> => {
    const a = await rpc.getAppointment(id);
    if (!a) return { erro: "Horário não encontrado na agenda." };
    const { userId } = await cadastro();
    return mine(a, userId) || alike(a) ? a : { erro: "Este horário é de outro paciente." };
  };

  return {
    agenda: tool({
      description:
        "Agenda (dr-agenda): horários deste paciente, com status, tipo, pagamento, valor e links. Por padrão, dos últimos 90 dias aos próximos 180. Só leitura.",
      inputSchema: z.object({
        de: z.string().optional().describe("Data inicial AAAA-MM-DD"),
        ate: z.string().optional().describe("Data final AAAA-MM-DD"),
      }),
      execute: async ({ de, ate }) => {
        const rpc = agenda();
        if (!rpc) return { erro: "Binding AGENDA não configurado." };
        try {
          const { userId } = await cadastro();
          const all = await rpc.listAppointments({ from: de ?? day(-90), to: ate ?? day(180) });
          const certos = all.filter((a) => mine(a, userId));
          const parecidos = all.filter((a) => !mine(a, userId) && alike(a));
          return {
            horarios: certos.map(view),
            ...(parecidos.length ? { comNomeParecido: parecidos.map(view), aviso: "Horários com nome parecido, sem ligação com o cadastro: confirme com o Dr. Gustavo se são deste paciente." } : {}),
          };
        } catch (err) {
          return failure(err);
        }
      },
    }),

    pagamento_conferir: tool({
      description: "Confere no provedor (Mercado Pago ou InfinitePay) se o pagamento de um horário deste paciente entrou. Só leitura do pagamento; atualiza o status na agenda.",
      inputSchema: z.object({ id: z.string().describe("ID do horário na agenda") }),
      execute: async ({ id }) => {
        const rpc = agenda();
        if (!rpc) return { erro: "Binding AGENDA não configurado." };
        try {
          const a = await owned(rpc, id);
          if ("erro" in a) return a;
          return await rpc.syncPayment(id);
        } catch (err) {
          return failure(err);
        }
      },
    }),

    agenda_alterar: tool({
      description:
        "Altera a agenda deste paciente: cria horário, remarca, confirma ou cancela. Só roda depois que o Dr. Gustavo confirma na conversa. Datas em horário de São Paulo, AAAA-MM-DDTHH:MM.",
      inputSchema: z.object({
        acao: z.enum(["criar", "remarcar", "confirmar", "cancelar"]),
        id: z.string().optional().describe("ID do horário (remarcar, confirmar, cancelar)"),
        inicio: z.string().optional().describe("Início, AAAA-MM-DDTHH:MM (criar, remarcar)"),
        duracaoMin: z.number().int().min(10).max(480).optional(),
        tipo: z.enum(["initial", "return", "therapy"]).optional().describe("initial = primeira consulta, return = retorno, therapy = terapia"),
        modalidade: z.enum(["online", "presencial"]).optional(),
        cobrar: z.boolean().optional().describe("Exigir pagamento antes da consulta"),
        enviarConvite: z.boolean().optional().describe("Enviar e-mail de convite ao paciente (padrão: não)"),
        observacoes: z.string().max(2000).optional(),
      }),
      needsApproval: true,
      execute: async ({ acao, id, inicio, duracaoMin, tipo, modalidade, cobrar, enviarConvite, observacoes }) => {
        const rpc = agenda();
        if (!rpc) return { erro: "Binding AGENDA não configurado." };
        try {
          if (acao === "criar") {
            if (!inicio) return { erro: "Informe o início." };
            const c = await cadastro();
            return await rpc.createAppointment({
              title: c.nome,
              person_name: c.nome,
              ...(c.userId ? { user_id: c.userId } : {}),
              starts_at: inicio,
              ...(duracaoMin ? { duration_min: duracaoMin } : {}),
              ...(tipo ? { visit_kind: tipo } : {}),
              ...(modalidade ? { modality: modalidade } : {}),
              ...(cobrar === undefined ? {} : { require_payment: cobrar }),
              send_email: enviarConvite === true,
              ...(observacoes ? { notes: observacoes } : {}),
            });
          }
          if (!id) return { erro: "Informe o id do horário." };
          const a = await owned(rpc, id);
          if ("erro" in a) return a;
          if (acao === "remarcar") {
            if (!inicio) return { erro: "Informe o novo início." };
            const r = await rpc.updateAppointment(id, { starts_at: inicio, ...(duracaoMin ? { duration_min: duracaoMin } : {}) });
            return r ? view(r) : { erro: "Horário não encontrado." };
          }
          const r = await rpc.updateAppointment(id, { status: acao === "confirmar" ? "confirmed" : "cancelled" });
          return r ? view(r) : { erro: "Horário não encontrado." };
        } catch (err) {
          return failure(err);
        }
      },
    }),

    pagamento_alterar: tool({
      description:
        "Pagamento e sala de um horário deste paciente: gera o link de pagamento, libera a sala sem cobrança, desfaz a liberação ou envia o convite por e-mail. Só roda depois que o Dr. Gustavo confirma na conversa.",
      inputSchema: z.object({
        acao: z.enum(["gerar_link", "liberar_sala", "bloquear_sala", "enviar_convite"]),
        id: z.string().describe("ID do horário na agenda"),
        motivo: z.string().max(300).optional().describe("Motivo da liberação sem cobrança"),
      }),
      needsApproval: true,
      execute: async ({ acao, id, motivo }) => {
        const rpc = agenda();
        if (!rpc) return { erro: "Binding AGENDA não configurado." };
        try {
          const a = await owned(rpc, id);
          if ("erro" in a) return a;
          if (acao === "gerar_link") return await rpc.checkout(id);
          if (acao === "liberar_sala") return await rpc.unlock(id, motivo);
          if (acao === "bloquear_sala") return await rpc.lock(id);
          return await rpc.sendEmail(id);
        } catch (err) {
          return failure(err);
        }
      },
    }),
  };
}
