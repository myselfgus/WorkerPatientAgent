---
name: WhiteSpace
colors:
  background: '#ffffff'
  surface-page: '#ffffff'
  surface-well: '#f4f4f5'
  surface-panel: '#ffffff'
  surface-chrome: '#ffffff'
  surface-overlay: '#ffffff'
  foreground: '#0a0a0a'
  muted-foreground: '#52525b'
  primary: 'hsl(240 5.9% 10%)'
  primary-foreground: '#ffffff'
  primary-graphite: '#383838'
  surface-line: '#e4e4e7'
  surface-line-strong: 'oklch(89% 0.012 258)'
  surface-hairline: '#ececee'
  glass-fill: 'rgba(255,255,255,0.22)'
  glass-border: 'rgba(255,255,255,0.72)'
  glass-border-strong-fallback: 'rgba(255,255,255,0.92)'
  dark-surface-page: '#1a1a1e'
  dark-surface-well: 'rgba(255,255,255,0.045)'
  dark-surface-chrome: 'rgba(255,255,255,0.055)'
  dark-surface-panel: 'rgba(255,255,255,0.08)'
  dark-surface-overlay: 'rgba(255,255,255,0.11)'
  dark-foreground: '#f4f4f5'
  dark-muted-foreground: '#a1a1aa'
  dark-glass-fill: 'rgba(255,255,255,0.05)'
typography:
  display:
    fontFamily: Urbanist
    fontSize: 32px
    fontWeight: '500'
    lineHeight: '1.12'
    letterSpacing: '-0.02em'
  empty-prompt:
    fontFamily: Urbanist
    fontSize: 26px
    fontWeight: '500'
    lineHeight: '1.12'
    letterSpacing: '-0.02em'
  title:
    fontFamily: Urbanist
    fontSize: 18px
    fontWeight: '500'
    lineHeight: '1.28'
    letterSpacing: '-0.015em'
  body:
    fontFamily: Nunito Sans
    fontSize: 14px
    fontWeight: '300'
    lineHeight: '1.55'
    letterSpacing: '-0.01em'
  chat:
    fontFamily: Nunito Sans
    fontSize: 13px
    fontWeight: '300'
    lineHeight: '1.6'
  code:
    fontFamily: Roboto Mono
    fontSize: 12px
    fontWeight: '400'
    lineHeight: '1.5'
rounded:
  xs: 6px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  2xl: 24px
  3xl: 28px
  pill: 9999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  composer-empty: 36rem
  composer-chat: 48rem
---

# Design system: WhiteSpace

**Referência:** artefato WhiteSpace fornecido pelo usuário, `https://claude.ai/artifact/5Vghewe4jCHTVptdA66zUq`.

**Código da prévia:** cópia local de `myselfgus/fellow`. O identificador legado do repositório e o prefixo Fellow Glass (`fg-*`) não renomeiam WhiteSpace. Este documento registra a composição existente e os ajustes locais; não propõe um dashboard novo.

## 1. Tema visual e atmosfera

WhiteSpace se organiza em branco, tinta e luz. O fundo da página recebe a aurora suave já existente. Os controles permanecem neutros, e a profundidade resulta de cavidades well, placas elevadas soft-neo e vidro com aro pérola. A aparência é leve, silenciosa e orientada à conversa, não a uma grade de cartões clínicos. O modo atual é estritamente monocromático: o fundo também não usa aurora colorida.

O espaço vazio do chat é intencional. O convite “Como posso ajudar?” e o composer ficam centralizados enquanto a conversa está vazia; depois da primeira mensagem, o composer passa para a região inferior. A sidebar de pacientes e as superfícies contextuais preservam o lugar e o comportamento originais. Não acrescentar agenda, biblioteca, cartões de exames, avatares fictícios ou recomendações clínicas para preencher esse espaço.

## 2. Paleta e papéis

### Fundação

| Papel | Claro | Escuro | Aplicação |
| --- | --- | --- | --- |
| Página | `#ffffff` | `#1a1a1e` | Fundo contínuo em escala de cinza |
| Well | `#f4f4f5` | Branco com alpha `.045` | Material recuado |
| Chrome | `#ffffff` | Branco com alpha `.055` | Superfície estrutural |
| Panel | `#ffffff` | Branco com alpha `.08` | Placa elevada; composer |
| Overlay | `#ffffff` | Branco com alpha `.11` | Superfícies sobrepostas |
| Vidro | Branco com alpha `.22` | Branco com alpha `.05` | `.glass-panel`, com blur original |

Superfícies translúcidas não equivalem a uma cor hexadecimal opaca. Manter seus tokens, em vez de substituir por aproximações. As bordas também podem ser OKLCH ou transparências.

### Tinta e interação

Tinta primária `#0a0a0a` no claro e `#f4f4f5` no escuro. Tinta secundária `#52525b` e `#a1a1aa`. A ação principal utiliza `--primary` e `--primary-foreground`, que invertem por tema. O grafite original é `#383838` no claro e `#e4e4e7` no escuro.

O vidro usa `--glass-border` e os realces existentes. O aro forte tem fallback branco `.92`; isso não significa que `--glass-border-white` seja declarado como token canônico em todos os arquivos. Não inventar tokens nem níveis de profundidade para satisfazer um mockup.

### Estados funcionais

Os controles do app foram refinados para remover tintas emerald, blue, red, amber, purple e orange dos estados visuais. Estados continuam distinguíveis por ícone, texto, opacidade e animação funcional existente. Tokens semânticos de status são neutralizados dentro de `.app-ground`; não adicionar cor decorativa a chips, seleção ou botões.

A restrição não transforma fotos, documentos, gráficos ou conteúdos abertos pelo usuário em escala de cinza. A aurora multimatiz foi desativada no modo monocromático; o fundo usa apenas escala de cinza.

## 3. Tipografia

### Famílias

**Urbanist** assume o display antes serifado e continua no papel de ênfase. **Nunito Sans** permanece no corpo e chat. **Roboto Mono** permanece em código e terminal, como exceção funcional monospaçada.

As fontes são carregadas por `src/whitespace-fonts.css`. `src/styles.css` aplica overrides locais de `--font-display` e do alias legado `--font-serif`. Os arquivos vendorizados de `src/fg/` permanecem intactos nesta revisão.

### Hierarquia

| Papel | Fonte | Tamanho | Peso | Entrelinha |
| --- | --- | --- | --- | --- |
| Display `.fg-display` | Urbanist | 32px | 500 | 1.12 |
| Convite vazio | Urbanist | 26px | 500 | 1.12 |
| Título | Urbanist | 18px | 500 | 1.28 |
| Subtítulo | Urbanist | 15px | 500 | 1.28 |
| Corpo | Nunito Sans | 14px | 300 | 1.55 |
| Chat/corpo compacto | Nunito Sans | 13px | 300 | 1.6 |
| Label | Urbanist | 12px | 500 | 1.4 |
| Meta | Nunito Sans | 11px | 400 | 1.4 |
| Eyebrow | Urbanist | 10px | 600 | 1.4 |
| Código | Roboto Mono | 12px | 400 | 1.5 |

Não aumentar display para peso 700 ou 48px sem necessidade específica. A classe pequena existente é `.fg-display--sm`, não `.fg-display-sm`. Caixa alta fica restrita a sobrelinhas curtas. Evitar `.font-display` em labels compactos: o bundle acopla essa classe ao tamanho de 32px, que pode vencer utilities de tamanho.

## 4. Componentes e interações

### Botões

Conservar variantes e dimensões de `Button`, baseadas nos tokens existentes. Não mover, escalar ou alterar padding em hover. A revisão afeta tinta de status e foco visível; ações continuam nos mesmos lugares. O foco de teclado dos botões recebe contorno em tinta para não depender de branco sobre branco.

A variante grafite recebe texto escuro via `--primary-foreground` quando seu fundo clareia no tema escuro. Esse ajuste pontual não certifica WCAG para todo o sistema; contraste de vidro depende do fundo efetivo.

### Materiais e composer

`.glass-panel` conserva `blur(14px) saturate(1.3)`, alpha `.22` claro/`.05` escuro, realces internos e `--shadow-panel`. Não foi trocado por alpha `.65`, blur de 20px ou saturação 180%.

`.chat-frame .composer-box` mantém a placa sólida no claro, sem `backdrop-filter`, raio de 28px e elevação original. A moldura não recebe aurora ou efeito cromático novo. Foco e hover seguem a implementação existente de sombra selected.

### Navegação e superfícies contextuais

A sidebar real abriga os pacientes e abre o conteúdo selecionado no mesmo espaço. Histórico fica em janela própria acessível pelo perfil. Canvas, terminal e Spaces vivem no painel contextual da conversa; o operador `g` tem sua superfície separada. Não há uma rail permanente de prontuário.

Ícones Phosphor no peso light permanecem. Não foram acrescentados avatares, emojis, conteúdo médico ou componentes de dashboard fictícios. Os ativos `logo-ink.png` e `logo-bone.png` existentes permanecem onde estavam.

### Inputs e ações

Conservar placeholders, anexos e atalhos. O convite vazio permanece “Como posso ajudar?”. Campos do composer conservam Nunito Sans e a superfície definida pelo design system. Paleta de comandos, perfil, histórico e seletores usam tipografia compacta de interface, não display de 32px.

## 5. Layout e responsividade

O breakpoint do app é **768px**. No desktop, a sidebar tem largura inicial de 288px e pode ser redimensionada ou recolhida. O chat ocupa o restante. O painel contextual da direita aparece sob demanda e é redimensionável. Em telas menores, os controles existentes abrem gavetas/superfícies apropriadas.

O composer conserva `36rem` máximo em conversa vazia e `48rem` em conversa ativa. A escala espacial original é 4, 8, 12, 16, 24, 32 e 48px. Densidades do pacote permanecem: app 16/8/12px; canvas 24/16/24px para padding/gap/stack.

O bundle também contém um blueprint `.fg-dock/.fg-stage/.fg-rail` de três colunas com breakpoint de 860px. Esse contrato do pacote **não descreve o JSX atualmente montado pelo app**. Não reconstruir a interface com base nele. `--content-measure` tem declarações distintas em spacing e typography; usar o valor computado da cascata.

## 6. Orientações para Stitch e próximas revisões

### Linguagem e referências

Solicitar “preservar a composição existente do WhiteSpace” antes de descrever materiais. Especificar sans-serif, branco/tinta/pérola, composer sólido e fundo estritamente monocromático. Mockup livre sem referência fiel não deve ser apresentado como interface implementada.

### Prompt de alteração incremental

> Preserve exatamente a disposição e os fluxos da interface WhiteSpace de referência: sidebar de pacientes, chat/composer e painéis sob demanda. Substitua somente o display serifado por Urbanist, mantenha Nunito Sans e mono técnico. Não invente cartões clínicos, menus ou avatares. Preserve tokens de vidro, raios e sombras. Use controles neutros, seleção pérola e hover estático. Não aplique cor aos botões, chips ou status decorativos.

### Processo

Preferir mudanças em código e inspeção da interface real, não regenerações livres da tela. Corrigir localmente em `src/styles.css`; `src/fg/` é cópia vendorizada. Declarar o delta implementado e diferenciar recomendações de alterações concluídas.

## 7. Revisão e limites da prévia

Nesta revisão foram implementados carregamento sem DM Serif, overrides sans-serif locais, tintas neutras em status, identidade WhiteSpace no título e ajuste pontual de foco/contraste. A estrutura não foi substituída por um dashboard novo. Gradientes cromáticos OKLCH do fundo foram desativados localmente; os tokens vendorizados permanecem intactos.

A prévia usa o app real em modo estritamente monocromático, com adaptador selecionado somente por `vite.config.preview.ts`. Pacientes ficam vazios; IA e ferramentas não estão conectadas. Enviar texto gera uma resposta explicitamente identificada como demonstração local para conferir o fluxo visual. As rotas da prévia não acessam Cloudflare/R2 nem modelos. `vite.config.ts`, servidor, autenticação e bindings de produção permanecem inalterados.

Os mockups anteriores de dashboard genérico não são referência válida. As alterações permanecem na cópia local: não houve push nem deploy.
