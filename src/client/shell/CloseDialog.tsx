// Diálogo "alterações não salvas": Esc cancela; Tab circula só entre os botões.
import { type KeyboardEvent, useEffect, useRef } from "react";

export function CloseDialog({ title, onConfirm, onCancel }: { title: string; onConfirm: () => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => prev?.focus?.();
  }, []);
  // Esc cancela; Tab circula só entre os botões do diálogo.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") return e.preventDefault(), onCancel();
    if (e.key !== "Tab") return;
    const els = [...(box.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.shiftKey ? (i <= 0 ? els.length - 1 : i - 1) : (i + 1) % els.length;
    e.preventDefault();
    els[next]?.focus();
  };
  return (
    <div className="scrim scrim--dialog">
      <div ref={box} className="dialog overlay" role="dialog" aria-modal="true" aria-labelledby="close-dialog-text" onKeyDown={onKey}>
        <p id="close-dialog-text">
          Há alterações não salvas em <strong>{title}</strong>. Fechar mesmo assim?
        </p>
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="ws-btn fg-btn ws-btn--outline fg-btn--outline" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="ws-btn fg-btn ws-btn--default fg-btn--default" onClick={onConfirm}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
