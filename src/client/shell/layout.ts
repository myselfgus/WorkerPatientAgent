export type CanvasItem = {
  id: string;
  kind: "doc" | "md" | "pdf" | "docx" | "slides" | "web";
  title: string;
  path?: string;
  url?: string;
  dirty: boolean;
  bytes?: number;
  tooLarge?: boolean;
  /** Markdown inicial (resposta do agente aberta no canvas); não é persistido. */
  content?: string;
};

export type CtxTab = "registro" | "memoria" | "fontes";

export type Layout = {
  left: boolean;
  canvas: boolean;
  ctxTab: CtxTab;
  items: CanvasItem[];
  active: string | null;
  pendingClose: string | null;
  /** Interno: o fechamento pendente veio de switchPatient (fecha todas as abas). */
  closeAll?: boolean;
};

export type OpenItem = Omit<CanvasItem, "id" | "dirty"> & { id?: string };

export type LayoutAction =
  | { type: "toggleLeft" }
  | { type: "toggleCanvas" }
  | { type: "setCtxTab"; tab: CtxTab }
  | { type: "open"; item: OpenItem }
  | { type: "activate"; id: string }
  | { type: "markDirty"; id: string; dirty: boolean }
  | { type: "requestClose"; id: string }
  | { type: "confirmClose" }
  | { type: "cancelClose" }
  | { type: "switchPatient" };

export const STORAGE_KEY = "wsk.layout.v1";
export const MAX_CANVAS_BYTES = 25_000_000;

export const defaultLayout: Layout = {
  left: true,
  canvas: false,
  ctxTab: "registro",
  items: [],
  active: null,
  pendingClose: null,
};

let counter = 0;

function removeItem(s: Layout, id: string): Layout {
  const idx = s.items.findIndex((i) => i.id === id);
  if (idx < 0) return { ...s, pendingClose: null, closeAll: undefined };
  const items = s.items.filter((i) => i.id !== id);
  let active = s.active;
  if (s.active === id) {
    active = (items[idx] ?? items[idx - 1])?.id ?? null;
  }
  return { ...s, items, active, pendingClose: null, closeAll: undefined };
}

export function layoutReducer(state: Layout, action: LayoutAction): Layout {
  switch (action.type) {
    case "toggleLeft":
      return { ...state, left: !state.left };
    case "toggleCanvas":
      return { ...state, canvas: !state.canvas };
    case "setCtxTab":
      return { ...state, ctxTab: action.tab };
    case "open": {
      const { item } = action;
      const existing = state.items.find(
        (i) =>
          (item.path !== undefined && i.path === item.path) ||
          (item.url !== undefined && i.url === item.url),
      );
      if (existing) return { ...state, active: existing.id, canvas: true };
      const id = item.id ?? item.path ?? item.url ?? `${item.kind}-${++counter}`;
      const created: CanvasItem = {
        ...item,
        id,
        dirty: false,
        ...(item.bytes !== undefined && item.bytes > MAX_CANVAS_BYTES ? { tooLarge: true } : {}),
      };
      return { ...state, items: [...state.items, created], active: id, canvas: true };
    }
    case "activate":
      return state.items.some((i) => i.id === action.id) ? { ...state, active: action.id } : state;
    case "markDirty":
      return {
        ...state,
        items: state.items.map((i) => (i.id === action.id ? { ...i, dirty: action.dirty } : i)),
      };
    case "requestClose": {
      const item = state.items.find((i) => i.id === action.id);
      if (!item) return state;
      if (item.dirty) return { ...state, pendingClose: item.id, closeAll: undefined };
      return removeItem(state, item.id);
    }
    case "confirmClose": {
      if (state.pendingClose === null) return state;
      if (state.closeAll) {
        return { ...state, items: [], active: null, pendingClose: null, closeAll: undefined };
      }
      return removeItem(state, state.pendingClose);
    }
    case "cancelClose":
      return { ...state, pendingClose: null, closeAll: undefined };
    case "switchPatient": {
      const dirty = state.items.find((i) => i.dirty);
      if (dirty) return { ...state, pendingClose: dirty.id, closeAll: true };
      return { ...state, items: [], active: null, pendingClose: null, closeAll: undefined };
    }
  }
}

const CTX_TABS: readonly string[] = ["registro", "memoria", "fontes"];

export function loadLayout(storage: { getItem(key: string): string | null }): Layout {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaultLayout };
    const p = JSON.parse(raw) as Record<string, unknown> | null;
    if (!p || typeof p !== "object") return { ...defaultLayout };
    return {
      ...defaultLayout,
      left: typeof p.left === "boolean" ? p.left : defaultLayout.left,
      canvas: typeof p.canvas === "boolean" ? p.canvas : defaultLayout.canvas,
      ctxTab:
        typeof p.ctxTab === "string" && CTX_TABS.includes(p.ctxTab)
          ? (p.ctxTab as CtxTab)
          : defaultLayout.ctxTab,
    };
  } catch {
    return { ...defaultLayout };
  }
}

export function saveLayout(storage: { setItem(key: string, value: string): void }, l: Layout): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ left: l.left, canvas: l.canvas, ctxTab: l.ctxTab }));
  } catch {
    /* storage indisponível: ignora */
  }
}
