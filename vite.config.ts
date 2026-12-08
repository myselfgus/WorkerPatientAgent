/// <reference types="vitest/config" />
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "test" ? [] : [cloudflare()])],
  // tokens.css entra como texto (?raw) no template do PDF; sem isto o Vitest o troca por string vazia.
  test: { css: { include: [/tokens\.css/] } },
}));
