import { useAgentChat } from "@cloudflare/think/react";
import { useAgent } from "agents/react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Markdown from "react-markdown";
import { conversationToMarkdown, downloadName, kindForPath, reportMarkdown, sourcesFromParts, transcriptIn } from "./chat/actions";
import { AgentActions, UserActions, downloadText, saveMarkdown, todaySP } from "./chat/MessageActions";
import type { Part } from "./chat/types";
import { Icon, IconDefs, type IconName } from "./icons";
import { CloseDialog } from "./shell/CloseDialog";
import { type Layout, type LayoutAction, type OpenItem, defaultLayout, layoutReducer, loadLayout, saveLayout } from "./shell/layout";
import { type Patient, type PatientContext, Seal, Sidebar } from "./shell/Sidebar";

// O canvas (pdf.js, TipTap, exportadores) fica num chunk à parte, baixado só quando a coluna abre.
const Canvas = lazy(() => import("./canvas/Canvas"));

// ---------------------------------------------------------------- tipos e utilidades

interface Model {
  key: string;
  label: string;
}
interface Resumo {
  id: string;
  nome: string;
  sessoes: string[];
  notas: string;
}
type Command = { name: string; args?: string; desc: string };

const COMMANDS: Command[] = [
  { name: "/paciente", args: "nome", desc: "Buscar e abrir um paciente" },
  { name: "/geral", desc: "Perguntar a todos os documentos" },
  { name: "/modelo", args: "nome", desc: "Trocar o modelo" },
  { name: "/registro", desc: "Abrir o registro de memória do paciente" },
  { name: "/limpar", desc: "Apagar a conversa atual" },
  { name: "/ajuda", desc: "Listar os comandos" },
];

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const storage = {
  get(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* navegador sem storage: segue sem lembrar */
    }
  },
};

function shortDate(session: string) {
  const [y, m, d] = session.slice(0, 10).split("-");
  return `${d}/${m}/${y.slice(2)}`;
}
function patientFromHash(): string | null {
  const m = location.hash.match(/^#\/p\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
}
function textOf(parts: Part[], sep: string) {
  return parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text!)
    .join(sep);
}
function lastWhere<T>(list: T[], pred: (x: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i])) return list[i];
  return undefined;
}
/** Primeiro título Markdown (`# ...`) do texto, para nomear o documento salvo ou a aba. */
function firstHeading(text: string) {
  return text.match(/^#{1,3}\s+(.+)$/m)?.[1].trim() || null;
}

// Abaixo de 960px: sidebar vira gaveta e o canvas vira folha de baixo.
const NARROW = "(max-width: 959.98px)";
function subscribeNarrow(cb: () => void) {
  const m = matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, () => matchMedia(NARROW).matches, () => false);
}

function initialLayout(): Layout {
  let l: Layout;
  try {
    l = loadLayout(localStorage);
  } catch {
    l = { ...defaultLayout };
  }
  // No celular a folha do canvas não abre sozinha ao carregar.
  return matchMedia(NARROW).matches ? { ...l, canvas: false } : l;
}

// ---------------------------------------------------------------- app

export function App() {
  const [patients, setPatients] = useState<Patient[] | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState(() => storage.get("wsk.model") ?? "glm-5.3");
  const [patientId, setPatientId] = useState<string | null>(patientFromHash);
  const [recents, setRecents] = useState<string[]>(() => JSON.parse(storage.get("wsk.recents") ?? "[]"));
  const [toast, setToast] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchSeed, setSearchSeed] = useState<{ term: string; n: number }>({ term: "", n: 0 });
  const [layout, rawDispatch] = useReducer(layoutReducer, undefined, initialLayout);
  const narrow = useNarrow();
  const [drawer, setDrawer] = useState(false);
  const [ctx, setCtx] = useState<PatientContext | null>(null);
  const [focusReq, setFocusReq] = useState(0);
  // Troca de paciente esperando o diálogo de "alterações não salvas".
  const [pendingNav, setPendingNav] = useState<{ id: string | null } | null>(null);
  const locked = layout.pendingClose !== null;
  // Sobreposição aberta no celular: gaveta da sidebar ou folha do canvas.
  const overlay: "drawer" | "sheet" | null = !narrow ? null : drawer ? "drawer" : layout.canvas ? "sheet" : null;
  const returnFocus = useRef<HTMLElement | null>(null);
  const prevOverlay = useRef(overlay);
  const leadRef = useRef<HTMLButtonElement>(null);
  const canvasBtnRef = useRef<HTMLButtonElement>(null);
  // Texto a pôr no composer do chat (Perguntar sobre este PDF, Citar no chat); a tela limpa ao usar.
  const [ask, setAsk] = useState<string | null>(null);
  const clearAsk = useCallback(() => setAsk(null), []);
  // Lidos pelo hashchange (registrado uma vez): paciente atual e se há aba suja.
  const patientRef = useRef(patientId);
  const dirtyRef = useRef(false);
  useLayoutEffect(() => {
    patientRef.current = patientId;
    dirtyRef.current = layout.items.some((i) => i.dirty);
  });

  /** Guarda onde estava o foco antes da primeira sobreposição de uma sequência (gaveta → folha mantém a origem). */
  const rememberFocus = useCallback(() => {
    if (overlay === null) returnFocus.current = document.activeElement as HTMLElement | null;
  }, [overlay]);

  // Ao abrir a folha, o foco vai para ela; ao fechar tudo, volta para onde estava (ou para o botão que abre).
  useEffect(() => {
    const prev = prevOverlay.current;
    prevOverlay.current = overlay;
    if (overlay === prev) return;
    if (overlay === "sheet") {
      document.querySelector<HTMLElement>('.col--canvas [role="tab"][aria-selected="true"]:not(:disabled), .col--canvas .canvas-close')?.focus();
    } else if (overlay === null) {
      const el = returnFocus.current;
      returnFocus.current = null;
      if (el?.isConnected && !el.closest("[inert]")) el.focus();
      else (prev === "drawer" ? leadRef.current : canvasBtnRef.current)?.focus();
    }
  }, [overlay]);

  useEffect(() => {
    fetch("/api/patients").then((r) => r.json()).then(setPatients).catch(() => setPatients([]));
    fetch("/api/models").then((r) => r.json()).then(setModels).catch(() => {});
    const onHash = () => {
      const id = patientFromHash();
      if (id === patientRef.current) return;
      if (dirtyRef.current) {
        // Voltar/avançar com aba suja: o endereço volta ao paciente atual e o diálogo decide.
        const prev = patientRef.current;
        history.replaceState(history.state, "", prev ? `#/p/${encodeURIComponent(prev)}` : location.pathname + location.search);
        rawDispatch({ type: "switchPatient" });
        setPendingNav({ id });
        return;
      }
      setPatientId(id);
      rawDispatch({ type: "switchPatient" });
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    try {
      saveLayout(localStorage, layout);
    } catch {
      /* storage indisponível */
    }
  }, [layout]);

  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);

  useEffect(() => {
    if (focusReq) searchRef.current?.focus();
  }, [focusReq]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  // Esc fecha a gaveta ou a folha do canvas (o diálogo trata o próprio Esc).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || locked) return;
      if (drawer) setDrawer(false);
      else if (narrow && layout.canvas) rawDispatch({ type: "toggleCanvas" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer, narrow, layout.canvas, locked]);

  // Com um fechamento pendente, abas não abrem nem fecham até o diálogo ser respondido.
  const dispatch = useCallback(
    (a: LayoutAction) => {
      if (locked && (a.type === "open" || a.type === "activate" || a.type === "requestClose")) return;
      rawDispatch(a);
    },
    [locked],
  );

  const byId = useMemo(() => new Map((patients ?? []).map((p) => [p.id, p])), [patients]);
  const current = patientId ? byId.get(patientId) ?? { id: patientId, label: patientId } : null;

  const go = useCallback((id: string | null) => {
    location.hash = id ? `#/p/${encodeURIComponent(id)}` : "";
    if (id) {
      setRecents((prev) => {
        const next = [id, ...prev.filter((x) => x !== id)].slice(0, 8);
        storage.set("wsk.recents", JSON.stringify(next));
        return next;
      });
    }
  }, []);

  const openPatient = useCallback(
    (id: string | null) => {
      setDrawer(false);
      if (id === patientId) return go(id);
      rawDispatch({ type: "switchPatient" });
      if (layout.items.some((i) => i.dirty)) setPendingNav({ id });
      else go(id);
    },
    [patientId, layout.items, go],
  );

  const confirmClose = () => {
    rawDispatch({ type: "confirmClose" });
    if (pendingNav) go(pendingNav.id);
    setPendingNav(null);
  };
  const cancelClose = () => {
    rawDispatch({ type: "cancelClose" });
    setPendingNav(null);
  };

  /** Mostra a sidebar (gaveta no celular, expande no desktop). */
  const revealSidebar = useCallback(() => {
    if (narrow) (rememberFocus(), setDrawer(true));
    else if (!layout.left) rawDispatch({ type: "toggleLeft" });
  }, [narrow, layout.left, rememberFocus]);

  const revealSearch = useCallback(() => {
    revealSidebar();
    setFocusReq((n) => n + 1);
  }, [revealSidebar]);

  const openItem = useCallback(
    (item: OpenItem) => {
      if (locked) return;
      if (narrow) (rememberFocus(), setDrawer(false));
      // O reducer só reconhece repetição por caminho/URL; aba já aberta com o mesmo id é ativada.
      if (item.id && layout.items.some((i) => i.id === item.id)) {
        rawDispatch({ type: "activate", id: item.id });
        if (!layout.canvas) rawDispatch({ type: "toggleCanvas" });
      } else rawDispatch({ type: "open", item });
    },
    [locked, narrow, layout.items, layout.canvas, rememberFocus],
  );

  const openSource = useCallback(
    (path: string) => {
      const name = path.split("/").pop() || path;
      if (/\.[a-z0-9]+$/i.test(name) || !patientId) return openItem({ kind: kindForPath(path), title: name, path });
      // Fonte de ler_sessao é a pasta da consulta: abre o primeiro transcript legível dela.
      fetch(`/api/patients/${encodeURIComponent(patientId)}/files`)
        .then((r) => (r.ok ? (r.json() as Promise<{ caminho: string; bytes: number }[]>) : Promise.reject(new Error(`Erro ${r.status}`))))
        .then((list) => {
          const hit = transcriptIn(list, path);
          if (!hit) return setToast("Nenhum arquivo legível nesta consulta");
          openItem({ kind: kindForPath(hit.caminho), title: `${shortDate(path)} · ${hit.caminho.split("/").pop()}`, path: hit.caminho, bytes: hit.bytes });
        })
        .catch(() => setToast("Não foi possível listar os arquivos da consulta."));
    },
    [openItem, patientId],
  );

  const askInChat = useCallback(
    (text: string) => {
      setAsk(text);
      // No celular a folha cobre o composer: fecha para o texto aparecer.
      if (narrow && layout.canvas) rawDispatch({ type: "toggleCanvas" });
    },
    [narrow, layout.canvas],
  );

  const showRegistro = useCallback(() => {
    rawDispatch({ type: "setCtxTab", tab: "registro" });
    revealSidebar();
  }, [revealSidebar]);

  const chooseModel = useCallback(
    (arg: string) => {
      const a = fold(arg);
      const list = models.length ? models : [{ key: model, label: model }];
      const hit = a ? list.find((m) => fold(m.key).includes(a) || fold(m.label).includes(a)) : list[(list.findIndex((m) => m.key === model) + 1) % list.length];
      if (!hit) return setToast(`Modelo não encontrado: ${arg}`);
      setModel(hit.key);
      storage.set("wsk.model", hit.key);
      setToast(`Modelo: ${hit.label}`);
    },
    [models, model],
  );

  // Comandos globais; /limpar e /registro são tratados pela tela atual.
  const onGlobalCommand = useCallback(
    (name: string, arg: string) => {
      if (name === "/paciente") {
        setSearchSeed((s) => ({ term: arg, n: s.n + 1 }));
        revealSearch();
      } else if (name === "/geral") openPatient(null);
      else if (name === "/modelo") chooseModel(arg);
      else if (name === "/ajuda") setToast(COMMANDS.map((c) => `${c.name}${c.args ? ` ${c.args}` : ""}: ${c.desc}`).join("\n"));
      else setToast(`Comando desconhecido: ${name}. Digite /ajuda.`);
    },
    [chooseModel, openPatient, revealSearch],
  );

  const modelLabel = models.find((m) => m.key === model)?.label ?? model;
  const overlayOpen = narrow && (drawer || layout.canvas);

  const lead = (
    <button ref={leadRef} type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline ws-btn--icon fg-btn--icon only-narrow" aria-label="Pacientes e contexto" aria-expanded={drawer} onClick={() => (rememberFocus(), setDrawer(true))}>
      <Icon name="expandLeft" size={20} />
    </button>
  );
  const canvasButton = (
    <button ref={canvasBtnRef} type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline canvas-toggle" aria-pressed={layout.canvas} onClick={() => (layout.canvas || rememberFocus(), rawDispatch({ type: "toggleCanvas" }))}>
      <Icon name="canvas" />
      <span className="btn-label">Canvas</span>
    </button>
  );

  return (
    <div className={`shell${layout.left ? "" : " is-left-collapsed"}${layout.canvas ? " has-canvas" : ""}`}>
      <IconDefs />
      {overlayOpen && <div className="scrim" aria-hidden onClick={() => (drawer ? setDrawer(false) : rawDispatch({ type: "toggleCanvas" }))} />}

      <Sidebar
        collapsed={!narrow && !layout.left}
        drawer={narrow && drawer}
        onToggle={() => rawDispatch({ type: "toggleLeft" })}
        onClose={() => setDrawer(false)}
        onHome={() => openPatient(null)}
        onPick={openPatient}
        onRevealSearch={revealSearch}
        recents={recents}
        byId={byId}
        currentId={current?.id ?? null}
        search={<PatientSearch inputRef={searchRef} patients={patients} seed={searchSeed} onPick={(p) => openPatient(p.id)} onHotkey={revealSearch} />}
        modelMenu={<ModelMenu models={models} current={model} label={modelLabel} onPick={(k) => chooseModel(k)} />}
        ctx={current && ctx?.patientId === current.id ? ctx : null}
        ctxTab={layout.ctxTab}
        onCtxTab={(tab) => rawDispatch({ type: "setCtxTab", tab })}
        onOpenSource={openSource}
        openDisabled={locked}
      />

      <main className="col col--chat" inert={overlayOpen}>
        {current ? (
          <PatientView
            key={current.id}
            patient={current}
            model={model}
            onCommand={onGlobalCommand}
            onToast={setToast}
            onContext={setCtx}
            onShowRegistro={showRegistro}
            onOpen={openItem}
            openDisabled={locked}
            ask={ask}
            onAskUsed={clearAsk}
            lead={lead}
            canvasButton={canvasButton}
          />
        ) : (
          <GeneralView model={model} modelLabel={modelLabel} onCommand={onGlobalCommand} onToast={setToast} ask={ask} onAskUsed={clearAsk} lead={lead} canvasButton={canvasButton} />
        )}
      </main>

      {/* Com abas abertas o canvas fica montado (só escondido) ao fechar a coluna: edições não se perdem. */}
      {(layout.canvas || layout.items.length > 0) && (
        <Suspense
          fallback={
            <section className="col col--canvas ws-rail fg-rail" aria-label="Canvas" aria-busy="true" hidden={!layout.canvas}>
              <p className="pending canvas-pending">Abrindo o canvas…</p>
            </section>
          }
        >
          <Canvas hidden={!layout.canvas} items={layout.items} active={layout.active} dispatch={dispatch} patientId={current?.id ?? null} locked={locked} onAsk={askInChat} onToast={setToast} onOpen={openItem} />
        </Suspense>
      )}

      {locked && <CloseDialog title={layout.items.find((i) => i.id === layout.pendingClose)?.title ?? "esta aba"} onConfirm={confirmClose} onCancel={cancelClose} />}

      <div className="toast-region" role="status" aria-live="polite">
        {toast && (
          <div className="toast ws-toast fg-toast is-on" onClick={() => setToast(null)}>
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- busca de paciente

function PatientSearch({
  patients,
  onPick,
  onHotkey,
  inputRef,
  seed,
}: {
  patients: Patient[] | null;
  onPick: (p: Patient) => void;
  onHotkey: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  seed: { term: string; n: number };
}) {
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (seed.n) {
      setTerm(seed.term);
      setOpen(true);
    }
  }, [seed]);

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const hotkey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onHotkey();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", hotkey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", hotkey);
    };
  }, [onHotkey]);

  useEffect(() => {
    if (open) document.getElementById(`patient-opt-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index, open]);

  const results = useMemo(() => {
    const t = fold(term.trim());
    return (patients ?? []).filter((p) => !t || fold(p.label).includes(t)).slice(0, 60);
  }, [patients, term]);

  const pick = (p: Patient) => {
    onPick(p);
    setTerm("");
    setOpen(false);
    inputRef.current?.blur();
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(i + 1, results.length - 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(i - 1, 0)));
    else if (e.key === "Enter" && results[index]) (e.preventDefault(), pick(results[index]));
    else if (e.key === "Escape" && open) (e.stopPropagation(), setOpen(false), inputRef.current?.blur());
  };

  return (
    <div className="search" ref={box}>
      <Icon name="search" className="search-icon" />
      <input
        className="ws-input fg-input"
        ref={inputRef}
        type="search"
        value={term}
        placeholder="Buscar paciente"
        aria-label="Buscar paciente"
        autoComplete="off"
        enterKeyHint="go"
        role="combobox"
        aria-expanded={open}
        aria-controls="patient-results"
        aria-activedescendant={open && results[index] ? `patient-opt-${index}` : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => (setTerm(e.target.value), setIndex(0), setOpen(true))}
        onKeyDown={onKey}
      />
      {open && (
        <div className="search-results overlay" role="listbox" id="patient-results">
          <p className="search-count meta">
            {patients === null ? "Carregando pacientes…" : results.length ? `${results.length} de ${patients.length}` : "Nenhum paciente com esse nome."}
          </p>
          {results.map((p, i) => (
            <button
              key={p.id}
              id={`patient-opt-${i}`}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={i === index}
              className={`search-item${i === index ? " is-active" : ""}`}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(p)}
            >
              <Seal label={p.label} size="sm" />
              <span>{p.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ModelMenu({ models, current, label, onPick }: { models: Model[]; current: string; label: string; onPick: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return (
    <div className="model" ref={ref}>
      <button type="button" className="ws-btn fg-btn ws-glass-drop fg-glass-drop model-button" aria-haspopup="menu" aria-expanded={open} aria-label={`Modelo: ${label}`} onClick={() => setOpen((o) => !o)}>
        <span>{label}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="model-menu overlay" role="menu">
          {models.map((m) => (
            <button key={m.key} type="button" role="menuitemradio" aria-checked={m.key === current} onClick={() => (onPick(m.key), setOpen(false))}>
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- composer com slash commands

const CLIPBOARD_DENIED = "Permita o acesso à área de transferência para colar";

function Composer({
  busy,
  placeholder,
  onSend,
  onCommand,
  onStop,
  onToast,
  listFiles,
  uploadFile,
  draft,
  onDraftUsed,
}: {
  busy: boolean;
  placeholder: string;
  onSend: (t: string) => void;
  onCommand: (n: string, a: string) => void;
  onStop?: () => void;
  onToast: (t: string) => void;
  /** Arquivos da pasta do paciente para anexar (cita o caminho); ausente fora do paciente. */
  listFiles?: () => Promise<string[]>;
  /** Envia um arquivo do aparelho para a pasta do paciente e devolve o caminho gravado. */
  uploadFile?: (file: File) => Promise<string>;
  draft?: string | null;
  onDraftUsed?: () => void;
}) {
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const [attachOpen, setAttachOpen] = useState(false);
  const [files, setFiles] = useState<string[] | null>(null);
  const [uploading, setUploading] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<HTMLDivElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  // Posição do cursor a aplicar depois que o texto inserido for renderizado.
  const caret = useRef<number | null>(null);

  useEffect(() => {
    if (!draft) return;
    setText(draft);
    ref.current?.focus();
    onDraftUsed?.();
  }, [draft, onDraftUsed]);
  const menu = text.startsWith("/") && !/\s/.test(text) ? COMMANDS.filter((c) => c.name.startsWith(fold(text))) : [];

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "";
    if (text) el.style.height = `${Math.min(el.scrollHeight, innerHeight * 0.4)}px`;
  }, [text]);

  useEffect(() => {
    if (!attachOpen) return;
    const close = (e: PointerEvent) => !attachRef.current?.contains(e.target as Node) && setAttachOpen(false);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [attachOpen]);

  const run = (value: string) => {
    const t = value.trim();
    if (!t) return;
    setText("");
    if (t.startsWith("/")) {
      const sp = t.indexOf(" ");
      onCommand(fold(sp < 0 ? t : t.slice(0, sp)), sp < 0 ? "" : t.slice(sp + 1).trim());
    } else if (!busy) onSend(t);
  };
  const pick = (c: Command) => (c.args ? (setText(`${c.name} `), ref.current?.focus()) : run(c.name));

  useLayoutEffect(() => {
    if (caret.current === null) return;
    ref.current?.focus();
    ref.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  /** Insere na posição do cursor (substitui a seleção) sobre o texto mais recente; o cursor vai para depois do trecho. */
  const insert = (snippet: string) => {
    const el = ref.current;
    const selStart = el?.selectionStart;
    const selEnd = el?.selectionEnd;
    setText((prev) => {
      const start = Math.min(selStart ?? prev.length, prev.length);
      const end = Math.min(Math.max(selEnd ?? start, start), prev.length);
      caret.current = start + snippet.length;
      return prev.slice(0, start) + snippet + prev.slice(end);
    });
  };

  const paste = () => {
    if (!navigator.clipboard?.readText) return onToast(CLIPBOARD_DENIED);
    navigator.clipboard.readText().then(insert, () => onToast(CLIPBOARD_DENIED));
  };

  /** Envia os arquivos escolhidos no aparelho, um por vez, e cita cada caminho na mensagem. */
  const sendFromDevice = async (list: FileList | null) => {
    if (!uploadFile || !list?.length) return;
    setAttachOpen(false);
    const chosen = Array.from(list);
    setUploading(chosen.length);
    for (const file of chosen) {
      try {
        insert(`\`${await uploadFile(file)}\` `);
      } catch (err) {
        onToast(`Não foi possível enviar ${file.name}: ${err instanceof Error ? err.message : "erro"}`);
      }
      setUploading((n) => Math.max(0, n - 1));
    }
    setFiles(null);
    if (fileInput.current) fileInput.current.value = "";
  };

  const toggleAttach = () => {
    setAttachOpen((o) => !o);
    if (files === null && listFiles)
      listFiles().then(setFiles, () => {
        setFiles([]);
        onToast("Não foi possível listar os arquivos da pasta.");
      });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu.length) {
      if (e.key === "ArrowDown") return e.preventDefault(), setIndex((i) => (i + 1) % menu.length);
      if (e.key === "ArrowUp") return e.preventDefault(), setIndex((i) => (i - 1 + menu.length) % menu.length);
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) return e.preventDefault(), pick(menu[Math.min(index, menu.length - 1)]);
    }
    // No celular Enter quebra linha; no desktop Enter envia.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(hover: hover)").matches) (e.preventDefault(), run(text));
  };

  return (
    <form className="composer ws-composer-box fg-composer-box" onSubmit={(e: FormEvent) => (e.preventDefault(), run(text))}>
      {menu.length > 0 && (
        <div className="slash overlay" role="listbox">
          {menu.map((c, i) => (
            <button key={c.name} type="button" className={i === index ? "is-active" : ""} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
              <strong>
                {c.name}
                {c.args && <em> {c.args}</em>}
              </strong>
              <span>{c.desc}</span>
            </button>
          ))}
        </div>
      )}
      <textarea
        className="ws-input fg-input"
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label="Mensagem"
        enterKeyHint="send"
        onChange={(e) => (setText(e.target.value), setIndex(0))}
        onKeyDown={onKey}
      />
      <div className="composer-bar">
        {listFiles && (
          <div
            className="attach"
            ref={attachRef}
            onKeyDown={(e) => {
              // Esc fecha só a lista (não a gaveta nem a folha) e devolve o foco ao botão.
              if (e.key === "Escape" && attachOpen) (e.stopPropagation(), setAttachOpen(false), attachButton.current?.focus());
            }}
          >
            <button ref={attachButton} type="button" className="act act--icon" aria-label="Anexar arquivo da pasta ou do aparelho" aria-controls="attach-list" aria-expanded={attachOpen} onClick={toggleAttach}>
              <Icon name="paperclip" />
            </button>
            {attachOpen && (
              <div className="attach-menu overlay" id="attach-list">
                {uploadFile && (
                  <button type="button" className="attach-device" onClick={() => fileInput.current?.click()}>
                    <span className="meta">Enviar do aparelho…</span>
                  </button>
                )}
                {files === null ? (
                  <p className="pending">Listando a pasta…</p>
                ) : files.length ? (
                  <ul aria-label="Arquivos da pasta">
                    {files.map((f) => (
                      <li key={f}>
                        <button type="button" onClick={() => (insert(`\`${f}\` `), setAttachOpen(false))}>
                          <span className="meta">{f}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="pending">Nenhum arquivo na pasta.</p>
                )}
              </div>
            )}
          </div>
        )}
        {uploadFile && <input ref={fileInput} type="file" multiple hidden onChange={(e) => void sendFromDevice(e.target.files)} />}
        {uploading > 0 && <span className="pending" role="status">Enviando {uploading} arquivo{uploading > 1 ? "s" : ""}…</span>}
        <button type="button" className="act" onClick={paste}>
          <Icon name="clipboard" />
          <span>Colar</span>
        </button>
        <span className="spacer" />
        {busy && onStop ? (
          <button type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline composer-stop" onClick={onStop}>
            <Icon name="stop" />
            Parar
          </button>
        ) : (
          <button type="submit" className="ws-btn fg-btn ws-btn--default fg-btn--default ws-btn--icon fg-btn--icon" disabled={busy || !text.trim()} aria-label="Enviar">
            <Icon name="arrowUp" />
          </button>
        )}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- paciente (agente Think)

const TOOL_LABEL: Record<string, { icon: IconName; label: (i: Record<string, unknown>) => string }> = {
  listar_sessoes: { icon: "calendar", label: () => "Listou as consultas" },
  ler_sessao: { icon: "document", label: (i) => `Leu a consulta de ${typeof i.sessao === "string" ? shortDate(i.sessao) : "?"}` },
  listar_arquivos: { icon: "folderOpen", label: () => "Listou os arquivos da pasta" },
  ler_arquivo: { icon: "document", label: (i) => `Leu ${String(i.caminho ?? "um arquivo")}` },
  buscar: { icon: "search", label: (i) => `Buscou “${String(i.termo ?? "")}”` },
  atualizar_memoria: { icon: "pen", label: () => "Registrou na memória" },
  search_context: { icon: "brain", label: (i) => `Consultou a memória: ${String(i.query ?? "")}` },
  transcricao: { icon: "document", label: (i) => `Transcrição (WTM): ${String(i.acao ?? "")}` },
  documentacao: { icon: "document", label: (i) => `Documentação (WSM): ${String(i.acao ?? "")}` },
  painel_linguistico: { icon: "document", label: (i) => `Painel (WLS): ${String(i.acao ?? "")}` },
  cadastro: { icon: "document", label: () => "Consultou o cadastro" },
  gravacoes_teleconsulta: { icon: "document", label: () => "Viu as gravações de teleconsulta paradas" },
  trazer_arquivo: { icon: "folderOpen", label: (i) => `Trouxe ${String(i.origem ?? "um arquivo")} para a pasta` },
  mover_arquivo: { icon: "folderOpen", label: (i) => `Moveu ${String(i.de ?? "")} para ${String(i.para ?? "")}` },
  mover_para_lixo: { icon: "folderOpen", label: (i) => `Mandou ${String(i.caminho ?? "")} para a lixeira` },
  conferir_pasta: { icon: "folderOpen", label: () => "Conferiu a pasta" },
  agenda: { icon: "calendar", label: () => "Consultou a agenda" },
  pagamento_conferir: { icon: "calendar", label: () => "Conferiu o pagamento" },
  agenda_alterar: { icon: "calendar", label: (i) => `Agenda: ${ACTION_LABEL[String(i.acao)] ?? String(i.acao ?? "")}${typeof i.inicio === "string" ? ` em ${i.inicio.replace("T", " às ")}` : ""}` },
  pagamento_alterar: { icon: "calendar", label: (i) => `Pagamento e sala: ${ACTION_LABEL[String(i.acao)] ?? String(i.acao ?? "")}` },
};

const ACTION_LABEL: Record<string, string> = {
  criar: "criar horário",
  remarcar: "remarcar",
  confirmar: "confirmar horário",
  cancelar: "cancelar horário",
  gerar_link: "gerar link de pagamento",
  liberar_sala: "liberar a sala sem cobrança",
  bloquear_sala: "desfazer a liberação da sala",
  enviar_convite: "enviar convite por e-mail",
};

function toolName(part: Part) {
  return part.type === "dynamic-tool" ? part.toolName ?? "ferramenta" : part.type.slice(5);
}

function AgentParts({ parts, streaming, onApproval }: { parts: Part[]; streaming: boolean; onApproval?: (id: string, approved: boolean) => void }) {
  // Todo o raciocínio da resposta num só bloco, no topo.
  const reasoning = parts.filter((p) => p.type === "reasoning" && p.text).map((p) => p.text!.trim()).join("\n\n");
  const thinkingNow = streaming && parts[parts.length - 1]?.type === "reasoning";
  // Ferramentas seguidas viram uma linha de etiquetas; o texto fica entre elas, na ordem.
  const blocks: ReactNode[] = [];
  let tools: ReactNode[] = [];
  const flush = () => {
    if (tools.length) blocks.push(<div key={`tools-${blocks.length}`} className="tools">{tools}</div>);
    tools = [];
  };
  parts.forEach((part, i) => {
    if (part.type === "text" && part.text) {
      flush();
      blocks.push(<div key={i} className="prose"><Markdown>{part.text}</Markdown></div>);
    } else if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
      const name = toolName(part);
      const spec = TOOL_LABEL[name];
      const failed = part.state === "output-error";
      const done = part.state === "output-available";
      if (part.state === "approval-requested" && part.approval && onApproval) {
        // Ação que altera agenda ou pagamento: só roda com o sim do médico.
        const approvalId = part.approval.id;
        flush();
        blocks.push(
          <div key={i} className="approval" role="group" aria-label="Confirmação">
            <p>
              <Icon name={spec?.icon ?? "document"} size={14} /> {spec ? spec.label(part.input ?? {}) : name}
            </p>
            <div className="approval-actions">
              <button type="button" className="act" onClick={() => onApproval(approvalId, true)}>Confirmar</button>
              <button type="button" className="act" onClick={() => onApproval(approvalId, false)}>Recusar</button>
            </div>
          </div>,
        );
        return;
      }
      const denied = part.state === "output-denied";
      tools.push(
        <span key={i} className={`tool${name === "atualizar_memoria" ? " is-memory" : ""}${failed ? " is-error" : ""}${done || denied ? "" : " is-running"}`}>
          <Icon name={spec?.icon ?? "document"} size={14} />
          <span>
            {spec ? spec.label(part.input ?? {}) : name}
            {failed && `: ${part.errorText ?? "falhou"}`}
            {denied && " (recusado)"}
          </span>
        </span>,
      );
    }
  });
  flush();
  return (
    <>
      {reasoning && (
        <details className="reasoning">
          <summary>{thinkingNow ? "Pensando…" : "Ver raciocínio"}</summary>
          <p>{reasoning}</p>
        </details>
      )}
      {blocks}
    </>
  );
}

function PatientView({
  patient,
  model,
  onCommand,
  onToast,
  onContext,
  onShowRegistro,
  onOpen,
  openDisabled,
  ask,
  onAskUsed,
  lead,
  canvasButton,
}: {
  patient: Patient;
  model: string;
  onCommand: (n: string, a: string) => void;
  onToast: (t: string) => void;
  onContext: (c: PatientContext | null) => void;
  onShowRegistro: () => void;
  onOpen: (item: OpenItem) => void;
  openDisabled: boolean;
  ask: string | null;
  onAskUsed: () => void;
  lead: ReactNode;
  canvasButton: ReactNode;
}) {
  const agent = useAgent({ agent: "patient-agent", name: patient.id });
  const { messages, sendMessage, status, stop, clearHistory, connectionError, addToolApprovalResponse } = useAgentChat({ agent });
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const clearDraft = useCallback(() => setDraft(null), []);
  useEffect(() => {
    if (ask === null) return;
    setDraft(ask);
    onAskUsed();
  }, [ask, onAskUsed]);
  const log = useRef<HTMLDivElement>(null);
  const busy = status === "submitted" || status === "streaming";

  const loadResumo = useCallback(() => {
    (agent.call("resumo") as Promise<Resumo>).then(setResumo).catch(() => {});
  }, [agent]);
  const loadMemory = useCallback(() => agent.call("memoria") as Promise<string>, [agent]);

  useEffect(loadResumo, [loadResumo]);

  // Quando o agente registra algo, atualiza o registro exibido.
  const memoryWrites = messages.flatMap((m) => m.parts as Part[]).filter((p) => p.type === "tool-atualizar_memoria" && p.state === "output-available").length;
  useEffect(() => {
    if (memoryWrites) loadResumo();
  }, [memoryWrites, loadResumo]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [messages]);

  // Contexto para a sidebar: registro, fontes da última resposta e o leitor do Agent Memory.
  const lastAgent = lastWhere(messages, (m) => m.role === "assistant");
  const sourcesKey = lastAgent ? sourcesFromParts(lastAgent.parts as Part[]).join("\n") : "";
  const notas = resumo ? resumo.notas : null;
  useEffect(() => {
    onContext({ patientId: patient.id, label: patient.label, notas, sources: sourcesKey ? sourcesKey.split("\n") : [], loadMemory });
  }, [patient.id, patient.label, notas, sourcesKey, loadMemory, onContext]);
  useEffect(() => () => onContext(null), [onContext]);

  const command = (name: string, arg: string) => {
    if (name === "/limpar") (clearHistory(), onToast("Conversa apagada. O registro de memória continua."));
    else if (name === "/registro") onShowRegistro();
    else onCommand(name, arg);
  };

  const send = (text: string) => sendMessage({ text }, { body: { model } });
  const last = messages[messages.length - 1];
  const lastUserText = textOf((lastWhere(messages, (m) => m.role === "user")?.parts ?? []) as Part[], "");

  const exportChat = () => {
    const date = todaySP();
    const lines = messages.flatMap((m) =>
      m.role === "user" || m.role === "assistant" ? [{ role: m.role, text: textOf(m.parts as Part[], m.role === "user" ? "" : "\n\n") }] : [],
    );
    downloadText(downloadName(patient.id, date, "md"), conversationToMarkdown(patient.label, lines, date));
    onToast("Conversa exportada em Markdown.");
  };

  const saveAnswer = async (text: string) => {
    try {
      const caminho = await saveMarkdown(patient.id, firstHeading(text) ?? "resposta", text);
      onToast(`Salvo em ${caminho}`);
    } catch (err) {
      onToast(`Não foi possível salvar: ${(err as Error).message}`);
    }
  };

  // Relatório (bloco que começa com "# ") abre só ele; senão a resposta inteira.
  const openAnswer = (id: string, text: string) => {
    const content = reportMarkdown(text) ?? text;
    onOpen({ id: `msg-${id}`, kind: "doc", title: firstHeading(content) ?? "Resposta", content });
  };

  const listFiles = useCallback(
    () =>
      fetch(`/api/patients/${encodeURIComponent(patient.id)}/files`)
        .then((r) => (r.ok ? (r.json() as Promise<{ caminho: string }[]>) : Promise.reject(new Error(`Erro ${r.status}`))))
        .then((list) => list.map((f) => f.caminho)),
    [patient.id],
  );

  const uploadFile = useCallback(
    async (file: File) => {
      const res = await fetch(`/api/patients/${encodeURIComponent(patient.id)}/anexos/${encodeURIComponent(file.name)}`, {
        method: "PUT",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      });
      const body = (await res.json().catch(() => ({}))) as { caminho?: string; error?: string };
      if (!res.ok || !body.caminho) throw new Error(body.error ?? `erro ${res.status}`);
      return body.caminho;
    },
    [patient.id],
  );

  return (
    <section className="view">
      <header className="patient">
        {lead}
        <Seal label={patient.label} size="lg" />
        <div className="patient-id">
          <p className="eyebrow">Agente do paciente</p>
          <h1>{patient.label}</h1>
          <p className="meta">
            {resumo
              ? resumo.sessoes.length
                ? `${resumo.sessoes.length} ${resumo.sessoes.length === 1 ? "consulta" : "consultas"}`
                : "Nenhuma consulta transcrita"
              : "Abrindo a pasta…"}
          </p>
        </div>
        <button type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline ws-btn--icon fg-btn--icon" onClick={exportChat} disabled={messages.length === 0} aria-label="Exportar conversa">
          <Icon name="download" />
        </button>
        {canvasButton}
      </header>

      {!resumo && (
        <ol className="timeline is-loading" aria-hidden>
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <span className="timeline-skeleton">
                <span className="dot" />
                <span className="bar" />
              </span>
            </li>
          ))}
        </ol>
      )}
      {resumo && resumo.sessoes.length > 0 && (
        <ol className="timeline" aria-label="Consultas">
          {resumo.sessoes.map((s) => (
            <li key={s}>
              <button type="button" onClick={() => setDraft(`Resuma a consulta ${s}.`)} title={`Resumir a consulta ${s}`}>
                <span className="dot" aria-hidden />
                {shortDate(s)}
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="log" ref={log} aria-live="polite">
        {messages.length === 0 && (
          <div className="empty">
            <h2>O que você quer saber sobre {patient.label.split(" ")[0]}?</h2>
            <p>Eu leio as consultas, busco na pasta e registro na memória o que for importante.</p>
            <p>Toque numa data acima para resumir uma consulta, ou pergunte direto.</p>
          </div>
        )}
        {messages.map((m) => {
          const parts = m.parts as Part[];
          if (m.role === "user") {
            const text = textOf(parts, "");
            return (
              <div key={m.id} className="msg-user-wrap">
                <p className="msg-user ws-msg-user fg-msg-user">{text}</p>
                <UserActions text={text} onEdit={() => setDraft(text)} onToast={onToast} />
              </div>
            );
          }
          const text = textOf(parts, "\n\n");
          const streaming = busy && m === last;
          return (
            <article key={m.id} className="msg-agent ws-msg-assistant fg-msg-assistant">
              <AgentParts parts={parts} streaming={streaming} onApproval={(id, approved) => void addToolApprovalResponse({ id, approved })} />
              {!streaming && text && (
                <AgentActions
                  text={text}
                  onToast={onToast}
                  onSave={() => saveAnswer(text)}
                  onExport={exportChat}
                  onRedo={m === last && lastUserText && !busy ? () => send(lastUserText) : undefined}
                  onOpenCanvas={openDisabled ? undefined : () => openAnswer(m.id, text)}
                />
              )}
            </article>
          );
        })}
        {status === "submitted" && <p className="pending">Lendo a pasta…</p>}
        {connectionError && <p className="error">Conexão com o agente caiu. Recarregue a página para reconectar.</p>}
      </div>

      <Composer
        draft={draft}
        onDraftUsed={clearDraft}
        busy={busy}
        onStop={stop}
        onToast={onToast}
        listFiles={listFiles}
        uploadFile={uploadFile}
        placeholder={`Pergunte sobre ${patient.label.split(" ")[0]} ou digite /`}
        onSend={send}
        onCommand={command}
      />
    </section>
  );
}

// ---------------------------------------------------------------- busca geral (sem paciente)

interface GeneralMsg {
  role: "user" | "assistant";
  content: string;
  sources?: string[];
}

function GeneralView({
  model,
  modelLabel,
  onCommand,
  onToast,
  ask,
  onAskUsed,
  lead,
  canvasButton,
}: {
  model: string;
  modelLabel: string;
  onCommand: (n: string, a: string) => void;
  onToast: (t: string) => void;
  ask: string | null;
  onAskUsed: () => void;
  lead: ReactNode;
  canvasButton: ReactNode;
}) {
  const [msgs, setMsgs] = useState<GeneralMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const clearDraft = useCallback(() => setDraft(null), []);
  useEffect(() => {
    if (ask === null) return;
    setDraft(ask);
    onAskUsed();
  }, [ask, onAskUsed]);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [msgs]);

  const send = async (text: string) => {
    const history = [...msgs, { role: "user" as const, content: text }];
    setMsgs([...history, { role: "assistant", content: "" }]);
    setBusy(true);
    setThinking(true);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, messages: history.map(({ role, content }) => ({ role, content })) }),
      });
      if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Erro ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let answer = "";
      let sources: string[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const events = buf.split("\n\n");
        buf = events.pop() ?? "";
        for (const ev of events) {
          if (!ev.startsWith("data:")) continue;
          const e = JSON.parse(ev.slice(5)) as { type: string; text?: string; sources?: string[] };
          if (e.type === "meta") sources = e.sources ?? [];
          if (e.type === "delta") {
            setThinking(false);
            answer += e.text ?? "";
            setMsgs([...history, { role: "assistant", content: answer, sources }]);
          }
        }
      }
      if (!answer) throw new Error("O modelo não devolveu texto.");
      setMsgs([...history, { role: "assistant", content: answer, sources }]);
    } catch (err) {
      setMsgs(history.slice(0, -1));
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setBusy(false);
      setThinking(false);
    }
  };

  const command = (name: string, arg: string) => {
    if (name === "/limpar") (setMsgs([]), onToast("Conversa apagada."));
    else if (name === "/registro") onToast("Abra um paciente para ver o registro dele.");
    else onCommand(name, arg);
  };

  const exportChat = () => {
    const date = todaySP();
    downloadText(downloadName("geral", date, "md"), conversationToMarkdown("Todos os documentos", msgs.map((m) => ({ role: m.role, text: m.content })), date));
    onToast("Conversa exportada em Markdown.");
  };
  const lastUserText = lastWhere(msgs, (m) => m.role === "user")?.content ?? "";

  return (
    <section className="view">
      <header className="patient is-general">
        {lead}
        <div className="patient-id">
          <p className="eyebrow">Busca geral</p>
          <h1>Todos os documentos</h1>
          <p className="meta">wai-bucket inteiro · {modelLabel}</p>
        </div>
        <button type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline ws-btn--icon fg-btn--icon" onClick={exportChat} disabled={msgs.length === 0} aria-label="Exportar conversa">
          <Icon name="download" />
        </button>
        {canvasButton}
      </header>
      <div className="log" ref={log} aria-live="polite">
        {msgs.length === 0 && (
          <div className="empty">
            <h2>O que você procura nos documentos?</h2>
            <p>Pergunte algo que atravesse vários pacientes ou documentos.</p>
            <p>Para falar com o agente de uma pessoa, busque o nome na coluna da esquerda.</p>
          </div>
        )}
        {msgs.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="msg-user-wrap">
              <p className="msg-user ws-msg-user fg-msg-user">{m.content}</p>
              <UserActions text={m.content} onEdit={() => setDraft(m.content)} onToast={onToast} />
            </div>
          ) : (
            <article key={i} className="msg-agent ws-msg-assistant fg-msg-assistant">
              {m.content ? <div className="prose"><Markdown>{m.content}</Markdown></div> : thinking && <p className="pending">Buscando nos documentos…</p>}
              {m.sources && m.sources.length > 0 && !busy && (
                <details className="sources">
                  <summary>{m.sources.length} fontes</summary>
                  {m.sources.map((s) => <code key={s}>{s}</code>)}
                </details>
              )}
              {m.content && !(busy && i === msgs.length - 1) && (
                <AgentActions text={m.content} onToast={onToast} onExport={exportChat} onRedo={i === msgs.length - 1 && !busy && lastUserText ? () => send(lastUserText) : undefined} />
              )}
            </article>
          ),
        )}
      </div>
      <Composer draft={draft} onDraftUsed={clearDraft} busy={busy} onToast={onToast} placeholder="Pergunte aos documentos ou digite /" onSend={send} onCommand={command} />
    </section>
  );
}
