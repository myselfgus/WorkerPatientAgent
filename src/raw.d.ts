// Importação de texto do Vite (`?raw`), usada para embutir tokens.css no template do PDF.
declare module "*.css?raw" {
  const text: string;
  export default text;
}
