import { describe, expect, it } from "vitest";
import { slidesFromMarkdown, toDocx, toPptx } from "../src/client/canvas/exporters";

describe("slidesFromMarkdown", () => {
  it("capa no #, uma lâmina por ##, itens nos -", () => {
    expect(slidesFromMarkdown("# Capa\n## A\n- um\n- dois\n## B")).toEqual([
      { title: "Capa", bullets: [] },
      { title: "A", bullets: ["um", "dois"] },
      { title: "B", bullets: [] },
    ]);
  });
});

describe("toDocx", () => {
  it("gera um Blob não vazio", async () => {
    const blob = await toDocx("# T\n\ntexto", "T");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
  });
});

describe("toPptx", () => {
  it("gera um Blob não vazio", async () => {
    const blob = await toPptx(slidesFromMarkdown("# Capa\n## A\n- um"), "Capa");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
  });
});
