import { describe, expect, it } from "vitest";
import {
  layoutReducer,
  loadLayout,
  saveLayout,
  type Layout,
} from "../src/client/shell/layout";

const DEFAULT: Layout = {
  left: true,
  canvas: false,
  ctxTab: "registro",
  items: [],
  active: null,
  pendingClose: null,
};

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
  };
}

const pdf = (path: string, extra: object = {}) =>
  ({ type: "open", item: { kind: "pdf", title: path, path, ...extra } }) as const;

describe("layoutReducer", () => {
  it("alterna a coluna esquerda e o canvas", () => {
    const a = layoutReducer(DEFAULT, { type: "toggleLeft" });
    expect(a.left).toBe(false);
    const b = layoutReducer(a, { type: "toggleCanvas" });
    expect(b.canvas).toBe(true);
  });

  it("troca a aba de contexto", () => {
    expect(layoutReducer(DEFAULT, { type: "setCtxTab", tab: "fontes" }).ctxTab).toBe("fontes");
  });

  it("abrir o mesmo PDF duas vezes gera uma aba só", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("a.pdf"));
    expect(s.items).toHaveLength(1);
    expect(s.active).toBe(s.items[0].id);
    expect(s.canvas).toBe(true);
  });

  it("abrir a mesma URL reaproveita a aba", () => {
    const web = { type: "open", item: { kind: "web", title: "x", url: "https://a.b" } } as const;
    const s = layoutReducer(layoutReducer(DEFAULT, web), web);
    expect(s.items).toHaveLength(1);
  });

  it("abrir caminhos diferentes cria abas diferentes e ativa a última", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("b.pdf"));
    expect(s.items).toHaveLength(2);
    expect(s.active).toBe(s.items[1].id);
  });

  it("marca tooLarge quando bytes passa de 25 MB", () => {
    const big = layoutReducer(DEFAULT, pdf("x.pdf", { bytes: 30_000_000 }));
    expect(big.items[0].tooLarge).toBe(true);
    const small = layoutReducer(DEFAULT, pdf("y.pdf", { bytes: 1000 }));
    expect(small.items[0].tooLarge).toBeFalsy();
  });

  it("PDF acima de 25 MB abre como pdf com tooLarge", () => {
    const s = layoutReducer(DEFAULT, { type: "open", item: { kind: "pdf", title: "x.pdf", path: "x.pdf", bytes: 25_000_001 } });
    expect(s.items[0]).toMatchObject({ kind: "pdf", path: "x.pdf", tooLarge: true });
  });

  it("guarda o Markdown inicial (content) do item aberto", () => {
    const s = layoutReducer(DEFAULT, { type: "open", item: { id: "msg-1", kind: "doc", title: "Relatório", content: "# Relatório\n\ntexto" } });
    expect(s.items[0]).toMatchObject({ id: "msg-1", kind: "doc", content: "# Relatório\n\ntexto", dirty: false });
  });

  it("activate muda a aba ativa", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("b.pdf"));
    s = layoutReducer(s, { type: "activate", id: s.items[0].id });
    expect(s.active).toBe(s.items[0].id);
  });

  it("requestClose de aba limpa remove e ativa a vizinha da direita", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("b.pdf"));
    s = layoutReducer(s, pdf("c.pdf"));
    const [a, b, c] = s.items.map((i) => i.id);
    s = layoutReducer(s, { type: "activate", id: b });
    s = layoutReducer(s, { type: "requestClose", id: b });
    expect(s.items.map((i) => i.id)).toEqual([a, c]);
    expect(s.active).toBe(c);
    expect(s.pendingClose).toBeNull();
  });

  it("requestClose de aba suja não remove e define pendingClose", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    const id = s.items[0].id;
    s = layoutReducer(s, { type: "markDirty", id, dirty: true });
    s = layoutReducer(s, { type: "requestClose", id });
    expect(s.items).toHaveLength(1);
    expect(s.pendingClose).toBe(id);
  });

  it("confirmClose remove a aba e ativa a vizinha", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("b.pdf"));
    const [a, b] = s.items.map((i) => i.id);
    s = layoutReducer(s, { type: "markDirty", id: b, dirty: true });
    s = layoutReducer(s, { type: "requestClose", id: b });
    s = layoutReducer(s, { type: "confirmClose" });
    expect(s.items.map((i) => i.id)).toEqual([a]);
    expect(s.active).toBe(a);
    expect(s.pendingClose).toBeNull();
  });

  it("confirmClose da última aba deixa active nulo", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    const id = s.items[0].id;
    s = layoutReducer(s, { type: "markDirty", id, dirty: true });
    s = layoutReducer(s, { type: "requestClose", id });
    s = layoutReducer(s, { type: "confirmClose" });
    expect(s.items).toEqual([]);
    expect(s.active).toBeNull();
  });

  it("cancelClose limpa pendingClose e mantém a aba", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    const id = s.items[0].id;
    s = layoutReducer(s, { type: "markDirty", id, dirty: true });
    s = layoutReducer(s, { type: "requestClose", id });
    s = layoutReducer(s, { type: "cancelClose" });
    expect(s.pendingClose).toBeNull();
    expect(s.items).toHaveLength(1);
  });

  it("switchPatient sem abas sujas fecha tudo", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, { type: "switchPatient" });
    expect(s.items).toEqual([]);
    expect(s.active).toBeNull();
    expect(s.pendingClose).toBeNull();
  });

  it("switchPatient com aba suja não limpa e preenche pendingClose", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    const id = s.items[0].id;
    s = layoutReducer(s, { type: "markDirty", id, dirty: true });
    s = layoutReducer(s, { type: "switchPatient" });
    expect(s.items).toHaveLength(1);
    expect(s.pendingClose).toBe(id);
  });

  it("confirmClose após switchPatient limpa todas as abas", () => {
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, pdf("b.pdf"));
    const id = s.items[0].id;
    s = layoutReducer(s, { type: "markDirty", id, dirty: true });
    s = layoutReducer(s, { type: "switchPatient" });
    s = layoutReducer(s, { type: "confirmClose" });
    expect(s.items).toEqual([]);
    expect(s.active).toBeNull();
    expect(s.pendingClose).toBeNull();
  });
});

describe("loadLayout / saveLayout", () => {
  it("JSON inválido devolve o padrão", () => {
    expect(loadLayout(memoryStorage({ "wsk.layout.v1": "{" }))).toEqual(DEFAULT);
  });

  it("storage vazio devolve o padrão", () => {
    expect(loadLayout(memoryStorage())).toEqual(DEFAULT);
  });

  it("persiste só left, canvas e ctxTab", () => {
    const st = memoryStorage();
    let s = layoutReducer(DEFAULT, pdf("a.pdf"));
    s = layoutReducer(s, { type: "toggleLeft" });
    s = layoutReducer(s, { type: "setCtxTab", tab: "memoria" });
    saveLayout(st, s);
    expect(JSON.parse(st.data["wsk.layout.v1"])).toEqual({
      left: false,
      canvas: true,
      ctxTab: "memoria",
    });
    expect(loadLayout(st)).toEqual({ ...DEFAULT, left: false, canvas: true, ctxTab: "memoria" });
  });

  it("ignora valores de tipo errado", () => {
    const st = memoryStorage({ "wsk.layout.v1": '{"left":"x","canvas":1,"ctxTab":"zzz"}' });
    expect(loadLayout(st)).toEqual(DEFAULT);
  });
});
