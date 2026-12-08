// Documento editável (TipTap + Markdown). Abre Markdown/texto da pasta, DOCX (convertido com mammoth,
// como cópia: o original não muda) ou o Markdown de uma resposta do agente. Salvar grava um .md novo em
// arquivos/<tipo>/ (o servidor nunca sobrescreve).
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import type { CanvasItem, LayoutAction, OpenItem } from "../shell/layout";
import { type Exported, ExportBar } from "./ExportBar";
import { Unsupported } from "./Unsupported";
import { fetchFile, saveToFolder } from "./files";

type Load = "loading" | "ready" | "grande" | { error: string };

export default function DocEditor({
  item,
  patientId,
  dispatch,
  onToast,
  onOpen,
}: {
  item: CanvasItem;
  patientId: string | null;
  dispatch: (a: LayoutAction) => void;
  onToast: (t: string) => void;
  onOpen: (item: OpenItem) => void;
}) {
  const [load, setLoad] = useState<Load>(item.path ? "loading" : "ready");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<"pdf" | "docx" | null>(null);
  const [result, setResult] = useState<Exported | null>(null);
  const isDocx = item.path?.toLowerCase().endsWith(".docx") ?? false;
  // O onUpdate do TipTap é criado uma vez; o estado "sujo" atual vem por ref para não despachar a cada tecla.
  const dirty = useRef(item.dirty);
  dirty.current = item.dirty;

  const editor = useEditor({
    extensions: [StarterKit, Markdown],
    content: item.path ? "" : (item.content ?? ""),
    contentType: "markdown",
    editable: !item.path,
    editorProps: { attributes: { class: "prose doc-editor", "aria-label": `Documento ${item.title}`, "aria-multiline": "true", role: "textbox" } },
    onUpdate: () => {
      if (!dirty.current) dispatch({ type: "markDirty", id: item.id, dirty: true });
    },
  });

  // Carrega o arquivo da pasta (texto ou DOCX) sem marcar a aba como alterada.
  useEffect(() => {
    if (!item.path || !patientId) return;
    let live = true;
    const path = item.path;
    fetchFile(patientId, path)
      .then(async (res) => {
        if (res === "grande") return live && setLoad("grande");
        if (isDocx) {
          const { default: mammoth } = await import("mammoth");
          const { value } = await mammoth.convertToHtml({ arrayBuffer: await res.arrayBuffer() });
          if (!live) return;
          editor.commands.setContent(value, { contentType: "html", emitUpdate: false });
        } else {
          const text = await res.text();
          if (!live) return;
          editor.commands.setContent(text, { contentType: "markdown", emitUpdate: false });
        }
        editor.setEditable(true, false);
        setLoad("ready");
      })
      .catch((err: Error) => live && setLoad({ error: err.message || "Não foi possível abrir o arquivo." }));
    return () => {
      live = false;
    };
  }, [editor, item.path, patientId, isDocx]);

  if (load === "grande") return <Unsupported item={{ ...item, tooLarge: true }} patientId={patientId} />;

  const copy = () =>
    navigator.clipboard.writeText(editor.getMarkdown()).then(
      () => onToast("Markdown copiado."),
      () => onToast("Não foi possível copiar. Permita o acesso à área de transferência."),
    );

  const save = async () => {
    if (!patientId) return;
    setSaving(true);
    try {
      const saved = editor.getMarkdown();
      const caminho = await saveToFolder(patientId, item.title, "md", saved);
      // Edições feitas durante o envio continuam sujas.
      if (editor.getMarkdown() === saved) dispatch({ type: "markDirty", id: item.id, dirty: false });
      onToast(`Salvo em ${caminho}`);
    } catch (err) {
      onToast(`Não foi possível salvar: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const exportDocx = async () => {
    setBusy("docx");
    try {
      const { toDocx } = await import("./exporters");
      setResult({ blob: await toDocx(editor.getMarkdown(), item.title), title: item.title, formato: "docx" });
    } catch {
      onToast("Não foi possível gerar o DOCX.");
    } finally {
      setBusy(null);
    }
  };

  // PDF com as fontes do NovoCOR: o Worker monta o template e imprime no Browser Rendering.
  const exportPdf = async () => {
    setBusy("pdf");
    try {
      const res = await fetch("/api/render/pdf", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html: editor.getHTML(), titulo: item.title }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Erro ${res.status}`);
      setResult({ blob: await res.blob(), title: item.title, formato: "pdf" });
    } catch (err) {
      onToast(`Não foi possível gerar o PDF: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const openSlides = () => onOpen({ kind: "slides", title: `Slides · ${item.title}`, content: editor.getMarkdown() });

  const ready = load === "ready";
  const status = isDocx ? "Cópia editável do DOCX · o original não muda" : item.path ? `${item.path} · salvar cria uma cópia` : "Rascunho · editável";

  return (
    <>
      <div className="canvas-tools" role="toolbar" aria-label="Documento">
        <span className="meta canvas-path">{item.dirty ? `${status} · não salvo` : status}</span>
        <span className="spacer" />
        <button type="button" className="act" onClick={copy} disabled={!ready}>
          <Icon name="copy" size={16} />
          <span>Copiar</span>
        </button>
        {patientId && (
          <button type="button" className="act" onClick={save} disabled={!ready || saving}>
            <Icon name="diskette" size={16} />
            <span>{saving ? "Salvando…" : "Salvar na pasta"}</span>
          </button>
        )}
        <button type="button" className="act" onClick={openSlides} disabled={!ready}>
          <Icon name="slides" size={16} />
          <span>Slides</span>
        </button>
        <button type="button" className="act" onClick={exportDocx} disabled={!ready || busy !== null}>
          <Icon name="export" size={16} />
          <span>{busy === "docx" ? "Gerando…" : "Exportar DOCX"}</span>
        </button>
        <button type="button" className="ws-btn fg-btn ws-btn--default fg-btn--default ws-btn--sm fg-btn--sm" onClick={exportPdf} disabled={!ready || busy !== null}>
          {busy === "pdf" ? "Gerando…" : "Exportar PDF"}
        </button>
      </div>
      {result && <ExportBar result={result} patientId={patientId} onToast={onToast} onClose={() => setResult(null)} />}
      <div className="canvas-body">
        <div className="canvas-paper doc-paper">
          {load === "loading" && <p className="pending">Abrindo…</p>}
          {typeof load === "object" && <p className="error">{load.error}</p>}
          <EditorContent editor={editor} hidden={!ready} />
        </div>
      </div>
    </>
  );
}
