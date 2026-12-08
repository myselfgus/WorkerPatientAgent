// Gera src/client/tokens.css a partir do tokens.json do design system NovoCOR.
// Uso: node scripts/gen-tokens.mjs <caminho/para/tokens.json> > src/client/tokens.css
import fs from "node:fs";

const t = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
// "{muted-foreground}" no tokens.json é referência a outro token.
const ref = (v) => v.replace(/\{([a-z0-9-]+)\}/g, "var(--$1)");
const light = [], dark = [], plain = [];
const themed = (tok) => {
  if (typeof tok.value === "string") return plain.push(`  --${tok.name}: ${ref(tok.value)};`);
  light.push(`  --${tok.name}: ${ref(tok.value.light)};`);
  if (tok.value.dark) dark.push(`  --${tok.name}: ${ref(tok.value.dark)};`);
};
t.color.tokens.forEach(themed);
t.shadow.tokens.forEach(themed);
for (const fam of ["spacing", "radius", "blur", "layout"]) t[fam]?.tokens.forEach((x) => plain.push(`  --${x.name}: ${x.value};`));
for (const [k, v] of Object.entries(t.type.families)) plain.push(`  --font-${k}: ${v};`);
// Lato só em 300 (eyebrow) e 600/700 (strong): a 400 não entra.
const faces = t.type.fonts
  .filter((f) => !/Lato-400/.test(f.file))
  .map((f) => `@font-face { font-family: "${f.family}"; src: url("/fonts/${f.file.split("/").pop()}") format("woff2"); font-weight: ${f.weight}; font-style: ${f.style}; font-display: swap; }`);

console.log(`/* Gerado de tokens.json do design system NovoCOR (v${t.version}). Não editar à mão: scripts/gen-tokens.mjs. */\n`);
console.log(faces.join("\n") + "\n");
console.log(`:root {\n  color-scheme: light;\n${plain.join("\n")}\n${light.join("\n")}\n}\n`);
console.log(`@media (prefers-color-scheme: dark) {\n  :root {\n    color-scheme: dark;\n${dark.map((l) => "  " + l).join("\n")}\n  }\n}`);
