// Coluna da esquerda: marca, busca, pacientes recentes e o contexto do paciente aberto
// (Registro do MEMORY.md, Agent Memory, Fontes da última resposta). Recolhida, mostra só
// ícones e iniciais; no celular vira gaveta. O mesmo DOM serve aos três modos (CSS decide),
// para a busca não remontar ao abrir e fechar.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { Icon } from "../icons";
import type { CtxTab } from "./layout";

export interface Patient {
  id: string;
  label: string;
}

/** O que a tela do paciente expõe para a sidebar. */
export interface PatientContext {
  patientId: string;
  label: string;
  /** Notas do MEMORY.md; null enquanto carrega. */
  notas: string | null;
  /** Fontes lidas na última resposta do agente. */
  sources: string[];
  loadMemory: () => Promise<string>;
}

export function initials(label: string) {
  const words = label.split(" ").filter((w) => w.length > 2 || /^[A-Z]/.test(w));
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

// Selo do paciente: um poço afundado com as iniciais (o sistema não tem cor de marca).
export function Seal({ label, size = "md" }: { label: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`seal seal--${size}`} aria-hidden>
      {initials(label)}
    </span>
  );
}

const TABS: { id: CtxTab; label: string }[] = [
  { id: "registro", label: "Registro" },
  { id: "memoria", label: "Memória" },
  { id: "fontes", label: "Fontes" },
];

export function Sidebar({
  collapsed,
  drawer,
  onToggle,
  onClose,
  onHome,
  onPick,
  onRevealSearch,
  recents,
  byId,
  currentId,
  search,
  modelMenu,
  ctx,
  ctxTab,
  onCtxTab,
  onOpenSource,
  openDisabled,
}: {
  collapsed: boolean;
  /** Celular: gaveta aberta. */
  drawer: boolean;
  onToggle: () => void;
  onClose: () => void;
  onHome: () => void;
  onPick: (id: string) => void;
  onRevealSearch: () => void;
  recents: string[];
  byId: Map<string, Patient>;
  currentId: string | null;
  search: ReactNode;
  modelMenu: ReactNode;
  ctx: PatientContext | null;
  ctxTab: CtxTab;
  onCtxTab: (t: CtxTab) => void;
  onOpenSource: (path: string) => void;
  openDisabled: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (drawer) closeRef.current?.focus();
  }, [drawer]);

  return (
    <aside className={`col col--left ws-dock fg-dock${collapsed ? " is-collapsed" : ""}${drawer ? " is-open" : ""}`} aria-label="Pacientes e contexto">
      <div className="side-head">
        <button className="brand" type="button" onClick={onHome} aria-label="WSK: todos os documentos">
          <img className="brand-mark brand-mark--ink" src="/logo-ink.png" alt="" width="28" height="28" /><img className="brand-mark brand-mark--bone" src="/logo-bone.png" alt="" width="28" height="28" /><span className="brand-full ws-mark">wsk</span>
          <span className="brand-short" aria-hidden>
            w
          </span>
        </button>
        <button type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon side-toggle" onClick={onToggle} aria-label="Coluna lateral" aria-expanded={!collapsed}>
          <Icon name={collapsed ? "expandLeft" : "collapseLeft"} />
        </button>
        <button ref={closeRef} type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon side-close" onClick={onClose} aria-label="Fechar pacientes e contexto">
          <Icon name="close" size={20} />
        </button>
      </div>

      {search}
      <button type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon side-search-icon" onClick={onRevealSearch} aria-label="Buscar paciente">
        <Icon name="search" />
      </button>

      <nav className="side-list" aria-label="Pacientes">
        <button type="button" className={`side-item ws-dock__link fg-dock__link${currentId ? "" : " is-active"}`} aria-current={currentId ? undefined : "page"} onClick={onHome} aria-label="Todos os documentos">
          <span className="seal seal--sm" aria-hidden>
            <Icon name="library" size={16} />
          </span>
          <span className="side-label">Todos os documentos</span>
        </button>
        {recents.length > 0 && <p className="side-title eyebrow">Recentes</p>}
        {recents.map((id) => {
          const p = byId.get(id) ?? { id, label: id };
          const active = currentId === id;
          return (
            <button key={id} type="button" className={`side-item ws-dock__link fg-dock__link${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined} aria-label={p.label} onClick={() => onPick(id)}>
              <Seal label={p.label} size="sm" />
              <span className="side-label">{p.label}</span>
            </button>
          );
        })}
      </nav>

      {ctx && <ContextPanel ctx={ctx} tab={ctxTab} onTab={onCtxTab} onOpenSource={onOpenSource} openDisabled={openDisabled} />}

      <div className="side-foot">
        {modelMenu}
        <p className="side-credit">Ícones: Solar, por 480 Design (CC BY 4.0)</p>
      </div>
    </aside>
  );
}

function ContextPanel({ ctx, tab, onTab, onOpenSource, openDisabled }: { ctx: PatientContext; tab: CtxTab; onTab: (t: CtxTab) => void; onOpenSource: (path: string) => void; openDisabled: boolean }) {
  const [memory, setMemory] = useState<{ id: string; text: string } | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { patientId, loadMemory } = ctx;

  // O Agent Memory só é consultado quando a aba é aberta (uma vez por paciente).
  useEffect(() => {
    if (tab !== "memoria" || memory?.id === patientId) return;
    let live = true;
    loadMemory()
      .then((text) => live && setMemory({ id: patientId, text }))
      .catch(() => live && setMemory({ id: patientId, text: "Não foi possível ler o Agent Memory agora." }));
    return () => {
      live = false;
    };
  }, [tab, patientId, loadMemory, memory?.id]);

  // Setas trocam de aba (padrão de tablist com ativação automática).
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i - 1 + TABS.length) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  const notas = ctx.notas?.replace(/^## Registro do WSK\s*/, "");

  return (
    <section className="side-ctx" aria-label={`Contexto de ${ctx.label}`}>
      <hr className="hairline" />
      <p className="side-title eyebrow">Contexto de {ctx.label}</p>
      <div className="segmented" role="tablist" aria-label="Contexto" onKeyDown={onKey}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            id={`ctx-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls="ctx-panel"
            tabIndex={tab === t.id ? 0 : -1}
            className={tab === t.id ? "is-active" : ""}
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="side-ctx-body" id="ctx-panel" role="tabpanel" aria-labelledby={`ctx-tab-${tab}`} tabIndex={0}>
        {tab === "registro" &&
          (ctx.notas === null ? (
            <p className="pending">Abrindo a pasta…</p>
          ) : (
            <div className="ctx-well prose">
              <Markdown>{notas || "O agente ainda não registrou notas para este paciente."}</Markdown>
            </div>
          ))}
        {tab === "memoria" &&
          (memory?.id === patientId ? (
            <div className="ctx-card prose">
              <Markdown>{memory.text}</Markdown>
            </div>
          ) : (
            <p className="pending">Consultando o Agent Memory…</p>
          ))}
        {tab === "fontes" &&
          (ctx.sources.length ? (
            <ul className="ctx-sources">
              {ctx.sources.map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => onOpenSource(s)} disabled={openDisabled} aria-label={`Abrir ${s} no canvas`}>
                    <span className="seal seal--xs" aria-hidden>
                      <Icon name="document" size={14} />
                    </span>
                    <span className="meta">{s}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pending">A última resposta não leu nenhum arquivo.</p>
          ))}
      </div>
    </section>
  );
}
