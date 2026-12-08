import { describe, expect, it, vi } from "vitest";
import { agendaTools } from "../src/agenda";

const SLUG = "ana-beatriz-souza";
const appt = (over: Record<string, unknown> = {}) => ({ id: "a1", title: "Ana Beatriz Souza", person_name: "Ana Beatriz Souza", user_id: "u-1", starts_at: "2026-11-20T14:00", ends_at: "2026-11-20T14:50", status: "scheduled", ...over });
const CLIENTES = { search: async () => [{ userId: "u-1", slug: SLUG, nome: "Ana Beatriz Souza", email: "", whatsapp: "", cpf: "", meetingId: null }] };

type Tool = { execute: (i: Record<string, unknown>) => Promise<unknown>; needsApproval?: unknown };
const tools = (AGENDA: Record<string, unknown>) => agendaTools({ AGENDA, CLIENTES } as unknown as Env, SLUG) as unknown as Record<string, Tool>;

describe("agenda do paciente", () => {
  it("lista só os horários deste paciente; nome parecido vem à parte", async () => {
    const AGENDA = { listAppointments: vi.fn(async () => [appt(), appt({ id: "a2", user_id: null, person_name: "Ana Souza", title: "Ana Souza" }), appt({ id: "a3", user_id: "u-9", person_name: "Carlos Lima", title: "Carlos Lima" })]) };
    const out = (await tools(AGENDA).agenda!.execute({})) as { horarios: { id: string }[]; comNomeParecido: { id: string }[] };
    expect(out.horarios.map((h) => h.id)).toEqual(["a1"]);
    expect(out.comNomeParecido.map((h) => h.id)).toEqual(["a2"]);
  });

  it("alterar agenda e pagamento exigem confirmação; ler não", () => {
    const t = tools({});
    expect(t.agenda_alterar!.needsApproval).toBe(true);
    expect(t.pagamento_alterar!.needsApproval).toBe(true);
    expect(t.agenda!.needsApproval).toBeUndefined();
    expect(t.pagamento_conferir!.needsApproval).toBeUndefined();
  });

  it("cria horário com o nome e o cadastro do paciente, sem convite por padrão", async () => {
    const createAppointment = vi.fn(async () => ({ ok: true }));
    await tools({ createAppointment }).agenda_alterar!.execute({ acao: "criar", inicio: "2026-11-20T14:00", tipo: "return" });
    expect(createAppointment).toHaveBeenCalledWith({ title: "Ana Beatriz Souza", person_name: "Ana Beatriz Souza", user_id: "u-1", starts_at: "2026-11-20T14:00", visit_kind: "return", send_email: false });
  });

  it("não mexe em horário de outro paciente", async () => {
    const AGENDA = { getAppointment: async () => appt({ user_id: "u-9", person_name: "Carlos Lima", title: "Carlos Lima" }), updateAppointment: vi.fn(), unlock: vi.fn() };
    expect(await tools(AGENDA).agenda_alterar!.execute({ acao: "cancelar", id: "a3" })).toEqual({ erro: "Este horário é de outro paciente." });
    expect(await tools(AGENDA).pagamento_alterar!.execute({ acao: "liberar_sala", id: "a3" })).toEqual({ erro: "Este horário é de outro paciente." });
    expect(AGENDA.updateAppointment).not.toHaveBeenCalled();
    expect(AGENDA.unlock).not.toHaveBeenCalled();
  });

  it("cancela e libera a sala do próprio paciente", async () => {
    const AGENDA = { getAppointment: async () => appt(), updateAppointment: vi.fn(async () => appt({ status: "cancelled" })), unlock: vi.fn(async () => ({ ok: true })) };
    expect(await tools(AGENDA).agenda_alterar!.execute({ acao: "cancelar", id: "a1" })).toMatchObject({ id: "a1", status: "cancelled" });
    expect(AGENDA.updateAppointment).toHaveBeenCalledWith("a1", { status: "cancelled" });
    await tools(AGENDA).pagamento_alterar!.execute({ acao: "liberar_sala", id: "a1", motivo: "cortesia" });
    expect(AGENDA.unlock).toHaveBeenCalledWith("a1", "cortesia");
  });
});
