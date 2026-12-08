// Slides gerados do Markdown: lâmina 16:9 + miniaturas, Apresentar em tela cheia (setas trocam de lâmina)
// e exportação PPTX/DOCX com Baixar ou Salvar na pasta.
import { type KeyboardEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon } from "../icons";
import type { CanvasItem } from "../shell/layout";
import { type Exported, ExportBar } from "./ExportBar";
import { type Slide, slidesFromMarkdown, toDocx, toPptx } from "./exporters";

export default function SlidesView({ item, patientId, onToast }: { item: CanvasItem; patientId: string | null; onToast: (t: string) => void }) {
  const md = item.content ?? "";
  const slides = slidesFromMarkdown(md);
  const [n, setN] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const [busy, setBusy] = useState<"pptx" | "docx" | null>(null);
  const [result, setResult] = useState<Exported | null>(null);
  const title = slides[0]?.title || item.title;
  const go = (i: number) => setN(Math.min(Math.max(i, 0), Math.max(slides.length - 1, 0)));

  const exportAs = async (formato: "pptx" | "docx") => {
    setBusy(formato);
    try {
      const blob = formato === "pptx" ? await toPptx(slides, title) : await toDocx(md, title);
      setResult({ blob, title, formato });
    } catch {
      onToast(`Não foi possível gerar o ${formato.toUpperCase()}.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="canvas-tools" role="toolbar" aria-label="Slides">
        <span className="meta canvas-path">
          Slides · {slides.length} {slides.length === 1 ? "lâmina" : "lâminas"}
        </span>
        <span className="spacer" />
        <button type="button" className="act" onClick={() => setPresenting(true)} disabled={!slides.length}>
          <Icon name="play" size={16} />
          <span>Apresentar</span>
        </button>
        <button type="button" className="act" onClick={() => exportAs("docx")} disabled={busy !== null}>
          <Icon name="export" size={16} />
          <span>{busy === "docx" ? "Gerando…" : "Exportar DOCX"}</span>
        </button>
        <button type="button" className="act" onClick={() => exportAs("pptx")} disabled={busy !== null || !slides.length}>
          <Icon name="export" size={16} />
          <span>{busy === "pptx" ? "Gerando…" : "Exportar PPTX"}</span>
        </button>
      </div>
      {result && <ExportBar result={result} patientId={patientId} onToast={onToast} onClose={() => setResult(null)} />}
      <div className="canvas-body slides">
        {slides.length ? (
          <>
            <SlideCard slide={slides[n]} cover={n === 0} />
            <ol className="slides-thumbs" aria-label="Lâminas">
              {slides.map((s, i) => (
                <li key={i}>
                  <button type="button" className={`slides-thumb${i === n ? " is-active" : ""}`} aria-current={i === n ? "true" : undefined} aria-label={`Lâmina ${i + 1}: ${s.title || "sem título"}`} onClick={() => go(i)}>
                    <span>{s.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <div className="empty">
            <h2>Nenhuma lâmina</h2>
            <p>Use # para a capa, ## para cada lâmina e - para os tópicos.</p>
          </div>
        )}
      </div>
      {presenting && <Presenter slides={slides} start={n} onClose={(i) => (setPresenting(false), go(i))} />}
    </>
  );
}

function SlideCard({ slide, cover }: { slide: Slide; cover: boolean }) {
  return (
    <section className={`slide${cover && !slide.bullets.length ? " slide--cover" : ""}`} aria-label={slide.title || "Lâmina"}>
      <h2>{slide.title}</h2>
      {slide.bullets.length > 0 && (
        <ul>
          {slide.bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Apresentação em tela cheia (com camada fixa de reserva quando o navegador não deixa). */
function Presenter({ slides, start, onClose }: { slides: Slide[]; start: number; onClose: (at: number) => void }) {
  const [i, setI] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  // Sair da tela cheia pelo navegador (Esc do sistema) fecha a apresentação na lâmina atual.
  const onExit = useEffectEvent(() => onClose(i));

  useEffect(() => {
    const el = box.current;
    el?.focus();
    el?.requestFullscreen?.().catch(() => {});
    const onChange = () => !document.fullscreenElement && onExit();
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") (e.preventDefault(), setI((x) => Math.min(x + 1, slides.length - 1)));
    else if (e.key === "ArrowLeft" || e.key === "PageUp") (e.preventDefault(), setI((x) => Math.max(x - 1, 0)));
    else if (e.key === "Home") (e.preventDefault(), setI(0));
    else if (e.key === "End") (e.preventDefault(), setI(slides.length - 1));
    else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose(i));
  };

  return (
    <div ref={box} className="slides-present" role="dialog" aria-modal="true" aria-label="Apresentação" tabIndex={-1} onKeyDown={onKey} onClick={() => setI((x) => Math.min(x + 1, slides.length - 1))}>
      <SlideCard slide={slides[i]} cover={i === 0} />
      <p className="meta slides-count" aria-live="polite">
        {i + 1} / {slides.length} · setas trocam · Esc sai
      </p>
    </div>
  );
}
