// Navegador em modo leitura: o Worker abre a URL digitada no Browser Rendering e devolve texto e captura.
// Só a URL sai daqui; nada do paciente é enviado.
import { type FormEvent, useRef, useState } from "react";
import Markdown from "react-markdown";
import { Icon } from "../icons";
import type { CanvasItem } from "../shell/layout";

type Page = { url: string; titulo: string; markdown: string; capturaBase64: string };
type State = { kind: "idle" } | { kind: "loading"; url: string } | { kind: "error"; url: string; message: string } | { kind: "ok"; page: Page };

/** Completa o esquema quando o médico digita só o domínio. */
function normalize(input: string): string {
  const t = input.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
}

export default function WebView({ item, onAsk }: { item: CanvasItem; onAsk: (text: string) => void }) {
  const [address, setAddress] = useState(item.url ?? "");
  const [state, setState] = useState<State>({ kind: "idle" });
  const [history, setHistory] = useState<string[]>([]);
  const [view, setView] = useState<"texto" | "captura">("texto");
  // Só a resposta do último pedido é aplicada (respostas fora de ordem são ignoradas).
  const seq = useRef(0);

  const load = async (raw: string, push: boolean) => {
    const mine = ++seq.current;
    const url = normalize(raw);
    setAddress(url);
    setState({ kind: "loading", url });
    try {
      const res = await fetch("/api/web/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
      const body = (await res.json().catch(() => ({}))) as Partial<Page> & { error?: string };
      if (mine !== seq.current) return;
      if (!res.ok || typeof body.markdown !== "string") throw new Error(body.error ?? `Erro ${res.status}`);
      const page = body as Page;
      if (push && state.kind === "ok") setHistory((h) => [...h, state.page.url]);
      setAddress(page.url);
      setState({ kind: "ok", page });
    } catch (err) {
      if (mine === seq.current) setState({ kind: "error", url, message: (err as Error).message });
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (address.trim()) void load(address, true);
  };

  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    void load(prev, false);
  };

  const current = state.kind === "ok" ? state.page.url : state.kind === "idle" ? null : state.url;

  const cite = () => {
    if (state.kind !== "ok") return;
    const sel = getSelection()?.toString().trim();
    const quote = sel ? `${sel.split("\n").map((l) => `> ${l}`).join("\n")}\n\n` : "";
    onAsk(`${quote}Fonte: ${state.page.url}\n\n`);
  };

  return (
    <>
      <form className="canvas-tools web-bar" onSubmit={submit}>
        <button type="button" className="act act--icon" aria-label="Voltar" disabled={!history.length || state.kind === "loading"} onClick={back}>
          <Icon name="arrowLeft" size={16} />
        </button>
        <button type="button" className="act act--icon" aria-label="Recarregar" disabled={!current || state.kind === "loading"} onClick={() => current && load(current, false)}>
          <Icon name="refresh" size={16} />
        </button>
        <label className="web-address">
          <span className="sr-only">Endereço</span>
          <input className="dg-field ws-input fg-input" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://" value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        <button type="button" className="act" onClick={cite} disabled={state.kind !== "ok"}>
          <Icon name="chat" size={16} />
          <span>Citar no chat</span>
        </button>
      </form>
      <div className="canvas-body">
        <article className="canvas-paper web-paper" aria-busy={state.kind === "loading"}>
          <div className="web-head">
            <p className="meta">Modo leitura · nada do paciente é enviado</p>
            {state.kind === "ok" && (
              <div className="web-toggle" role="group" aria-label="Mostrar">
                <button type="button" className={`act${view === "texto" ? " is-on" : ""}`} aria-pressed={view === "texto"} onClick={() => setView("texto")}>
                  Texto
                </button>
                <button type="button" className={`act${view === "captura" ? " is-on" : ""}`} aria-pressed={view === "captura"} onClick={() => setView("captura")}>
                  Captura
                </button>
              </div>
            )}
          </div>
          {state.kind === "idle" && <p className="pending">Digite um endereço e tecle Enter.</p>}
          {state.kind === "loading" && <p className="pending">Abrindo {state.url}…</p>}
          {state.kind === "error" && <p className="error">Não foi possível ler a página: {state.message}</p>}
          {state.kind === "ok" &&
            (view === "texto" ? (
              <div className="prose web-text">
                <Markdown disallowedElements={["img"]}>{state.page.markdown}</Markdown>
              </div>
            ) : (
              <img className="web-shot" src={`data:image/jpeg;base64,${state.page.capturaBase64}`} alt={`Captura de ${state.page.titulo}`} />
            ))}
        </article>
      </div>
    </>
  );
}
