<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/voither-fina-escuro.svg">
    <img src="docs/marca/voither-fina.svg" alt="Voither" width="240">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/utente-logo-escuro.svg">
    <img src="docs/marca/utente-logo.svg" alt="Voither Utente" width="260">
  </picture>
</p>

<h1 align="center">WSK · PatientAgent</h1>

<p align="center">
  <img alt="Em produção" src="https://img.shields.io/badge/status-em%20produ%C3%A7%C3%A3o-3A58C3?style=flat-square">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20Agents%20SDK%20%C2%B7%20Think-3A58C3?style=flat-square">
  <img alt="A2A" src="https://img.shields.io/badge/protocolo-A2A%20%C2%B7%20RPC-3A58C3?style=flat-square">
</p>

<p align="center">
  Parte do Voither Utente
</p>

---

O **WSK** dá a cada paciente um **agente clínico próprio**, o **PatientAgent**. Ele conhece a pasta inteira do paciente (consultas, áudios, transcrições, documentação, receitas, exames e arquivos enviados) e as memórias que os outros serviços guardam sobre ele. O médico conversa com o agente de qualquer paciente, e outros agentes falam com ele pelo protocolo A2A.

A escolha de desenho é ter **um agente por paciente**, e não um agente geral que recebe o paciente como parâmetro. Cada agente tem o seu próprio estado, a sua conversa e a sua memória, e só enxerga a pasta do seu paciente. Isso torna o isolamento entre pacientes uma propriedade da arquitetura, e não uma regra que o modelo precisa lembrar.

O PatientAgent também **cuida da pasta**: confere de tempos em tempos o que cada consulta tem, manda adiante o que falta e é o dono da organização dos documentos do paciente.

Este repositório é o worker `wsk` (Cloudflare Workers, TypeScript, interface em React).

## Sumário

- [Na Voither](#na-voither)
- [O que o PatientAgent faz](#o-que-o-patientagent-faz)
- [Arquitetura](#arquitetura)
- [Como uma pergunta é respondida](#como-uma-pergunta-é-respondida)
- [Ferramentas](#ferramentas)
- [Aprovação do médico](#aprovação-do-médico)
- [Memória](#memória)
- [Conferência da pasta](#conferência-da-pasta)
- [Documentos do paciente](#documentos-do-paciente)
- [A2A](#a2a)
- [Modelos](#modelos)
- [A interface](#a-interface)
- [Pontos de acesso](#pontos-de-acesso)
- [Ligações com a plataforma](#ligações-com-a-plataforma)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Recursos e dados](#recursos-e-dados)
- [Tecnologia](#tecnologia)
- [Comandos](#comandos)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Testes](#testes)
- [Sobre esta cópia pública](#sobre-esta-cópia-pública)
- [Autoria](#autoria)

## Na Voither

A **Voither** é a plataforma. Cada módulo dela tem um nome, um ícone e uma cor. Este repositório (Worker `wsk`) faz parte do **Voither Utente**.

| | Módulo | Papel | Cor | Código público |
|---|---|---|---|---|
| <img src="docs/marca/praticien.svg" alt="" height="22"> | Voither Praticien | médico | esmeralda `#00764F` | [StagePraticien](https://github.com/myselfgus/StagePraticien) |
| <img src="docs/marca/utente.svg" alt="" height="22"> | **Voither Utente** | paciente | safira `#3A58C3` | [WorkerPatientAgent](https://github.com/myselfgus/WorkerPatientAgent) |
| <img src="docs/marca/kalender.svg" alt="" height="22"> | Voither Kalender | agenda | água-marinha `#008399` | [StageSchedular](https://github.com/myselfgus/StageSchedular) |
| <img src="docs/marca/ambiance.svg" alt="" height="22"> | Voither Ambiance | consulta | rubi `#AF283D` | [StageAmbiance](https://github.com/myselfgus/StageAmbiance), [WorkerScribeMeetings](https://github.com/myselfgus/WorkerScribeMeetings) |
| <img src="docs/marca/sema.svg" alt="" height="22"> | Voither Sema | linguagem | ametista `#7945AB` | [StageSemiolex](https://github.com/myselfgus/StageSemiolex) |
| <img src="docs/marca/apotheca.svg" alt="" height="22"> | Voither Apotheca | prescrição | topázio `#AB7306` | [apotheca](https://github.com/myselfgus/apotheca) |
| <img src="docs/marca/ward.svg" alt="" height="22"> | Voither Ward | gestão | cornalina `#B64E10` | — |
| <img src="docs/marca/polypress.svg" alt="" height="22"> | Voither Polypress | mídia | turmalina `#A8347F` | [WorkerMultimodalMedia](https://github.com/myselfgus/WorkerMultimodalMedia) |

Infraestrutura comum aos módulos: [WorkerDevelopWorker](https://github.com/myselfgus/WorkerDevelopWorker), [UsersAccessEntrance](https://github.com/myselfgus/UsersAccessEntrance), [TrainingNewTrainees](https://github.com/myselfgus/TrainingNewTrainees), [LinguisticClinicalCorpus](https://github.com/myselfgus/LinguisticClinicalCorpus), [StageRTT](https://github.com/myselfgus/StageRTT), [StageMCP](https://github.com/myselfgus/StageMCP).

### Com quem este serviço conversa

```mermaid
flowchart LR
  n_wsk(["PatientAgent<br/>wsk"]):::utente
  n_wsm["WSM<br/>wsm"]:::ambiance
  n_lcc["LCC<br/>lcc"]
  n_wtm["WTM<br/>wtm"]
  n_wls["Voither Sema<br/>wls"]:::sema
  n_dr_clientes["Voither Utente<br/>dr-clientes"]:::utente
  n_dr_agenda["Voither Kalender<br/>dr-agenda"]:::kalender
  n_apotheca["Voither Apotheca<br/>apotheca"]:::apotheca
  n_dr_doctor["Voither Praticien<br/>dr-doctor"]:::praticien
  n_wsk -->|"WsmRPC"| n_wsm
  n_wsk -->|"LccRPC"| n_lcc
  n_wsk -->|"WtmRPC · fetch"| n_wtm
  n_wsk -->|"WlsRPC"| n_wls
  n_wsk -->|"ClientesRPC"| n_dr_clientes
  n_wsk -->|"AgendaRPC"| n_dr_agenda
  n_wsk -->|"ApothecaRpc"| n_apotheca
  n_dr_agenda -->|"WskRPC"| n_wsk
  n_dr_doctor -->|"WskRPC"| n_wsk
  n_apotheca -->|"WskRPC"| n_wsk
  classDef praticien stroke:#00764F,stroke-width:2px
  classDef utente stroke:#3A58C3,stroke-width:2px
  classDef kalender stroke:#008399,stroke-width:2px
  classDef ambiance stroke:#AF283D,stroke-width:2px
  classDef sema stroke:#7945AB,stroke-width:2px
  classDef apotheca stroke:#AB7306,stroke-width:2px
  style n_wsk stroke-width:4px
```

As setas vêm das ligações de serviço declaradas no `wrangler.jsonc` deste repositório e dos outros repositórios públicos da Voither. O rótulo da seta é o ponto de entrada chamado (`fetch` quando a chamada é HTTP).

## O que o PatientAgent faz

| Pedido do médico | O que o agente faz |
|---|---|
| "Resuma a última consulta" | lê a nota e a transcrição da consulta mais recente |
| "O que ele está tomando hoje?" | busca na memória e nas receitas, e confirma nas consultas |
| "Isso interage com a sertralina?" | consulta a terminologia clínica oficial |
| "Remarque para semana que vem" | prepara a mudança na agenda e pede a aprovação do médico |
| "Faça a receita" | manda o pedido ao [Apotheca](https://github.com/myselfgus/apotheca), com os dados do cadastro |
| "Guarde este exame" | traz o arquivo para a pasta certa do paciente |
| "Transcreva este áudio" | envia ao serviço de transcrição e acompanha |

## Arquitetura

```mermaid
flowchart LR
  subgraph entradas[Entradas]
    ui[Interface do WSK]
    doc[Praticien<br/>página do médico]
    a2a[A2A<br/>outros agentes]
    rpc[WskRPC<br/>outros workers]
    cron[Cron<br/>a cada 3 horas]
  end

  subgraph worker[worker wsk]
    rotas[Rotas e guarda de paciente]
    pa[PatientAgent<br/>um por paciente · Think]
    filho[Agentes filhos<br/>um por conversa A2A]
    arq[Arquivos do paciente]
    busca[Busca geral<br/>AI Search]
  end

  subgraph plataforma[Voither]
    wtm[WTM]
    wsm[WSM]
    wls[Sema]
    cl[Utente]
    ag[Agenda]
    lcc[LCC]
    apo[Apotheca]
  end

  r2[(Pasta do paciente<br/>R2)]
  mem[(Agent Memory)]

  ui --> rotas
  doc --> rotas
  a2a --> rotas
  rotas --> pa
  rotas --> filho
  filho --> pa
  rpc --> arq
  cron --> pa
  ui --> busca
  pa --> r2
  pa --> mem
  arq --> r2
  pa --> wtm
  pa --> wsm
  pa --> wls
  pa --> cl
  pa --> ag
  pa --> lcc
  pa --> apo
```

| Recurso | Uso |
|---|---|
| Durable Object `PatientAgent` (SQLite) | um por paciente; a conversa, o estado da conferência e as tarefas A2A |
| R2 `wai-bucket` | a pasta `patients/{slug}/` |
| Agent Memory | a memória do WSK (`wsk-patients`) e a leitura das memórias dos outros serviços |
| AI Search | busca por significado nas pastas |
| Browser Rendering | leitura de páginas e geração de PDF |
| Workers AI | conversão de arquivos para texto e modelos abertos |
| Cron | conferência das pastas, a cada 3 horas |

O PatientAgent é construído sobre a classe **Think** do Agents SDK, que já traz a conversa persistente, o fluxo da resposta, as ferramentas e a aprovação humana. As ferramentas de arquivo do Think, que normalmente apontam para um disco virtual, aqui apontam para a pasta do paciente no R2.

## Como uma pergunta é respondida

```mermaid
sequenceDiagram
  autonumber
  participant M as Médico ou outro agente
  participant P as PatientAgent
  participant Me as Memórias
  participant F as Pasta do paciente
  participant S as Serviços da plataforma

  M->>P: pergunta
  P->>P: monta as instruções com o contexto da pasta
  P->>Me: busca por tema curto
  Me-->>P: contexto a confirmar
  loop ferramentas
    P->>F: lê consultas, notas e arquivos
    P->>S: terminologia, agenda, transcrição, documentação
  end
  P-->>M: resposta aos poucos, com o raciocínio
  P->>Me: guarda o que importa
```

O que vem da memória é tratado como **contexto a confirmar** nas consultas, e não como verdade. O contexto inicial é escolhido numa ordem fixa: o arquivo de memória e os arquivos da raiz da pasta, depois documentos e análises, depois uma transcrição por consulta (a revisão mais recente, quando existe). O total respeita o orçamento de contexto do modelo escolhido.

## Ferramentas

| Grupo | Ferramenta | O que faz |
|---|---|---|
| Pasta | `listar_sessoes`, `ler_sessao` | consultas do paciente e o conteúdo de uma delas |
| | `listar_arquivos`, `ler_arquivo` | arquivos da pasta; PDF, Word, planilha e imagem são convertidos em texto |
| | `buscar` | busca por significado no conteúdo |
| | `trazer_arquivo` | copia para a pasta um arquivo que está em outro lugar; a origem fica onde está |
| | `mover_arquivo`, `mover_para_lixo` | reorganiza dentro da pasta; a lixeira guarda o original |
| | `conferir_pasta` | roda a conferência na hora |
| Consulta | `transcricao` | consulta e pede transcrição ao WTM |
| | `documentacao` | consulta e pede a documentação da consulta ao WSM |
| | `gravacoes_teleconsulta` | gravações que esperam a escolha da pasta |
| | `painel_linguistico` | painel e leitura do caso, do Sema |
| Cadastro e agenda | `cadastro` | dados do cadastro |
| | `agenda`, `pagamento_conferir` | horários e pagamentos |
| | `agenda_alterar`, `pagamento_alterar` | mudanças, com aprovação |
| Terminologia | `lcc_cid`, `lcc_medicamento`, `lcc_posologia`, `lcc_interacoes` | CID-10, medicamentos, posologia e interações |
| | `lcc_normas_prescricao`, `lcc_protocolos` | normas e protocolos |
| | `lcc_verificar_texto`, `lcc_linguistica` | conferência de um texto e referência linguística |
| Prescrição | `prescrever` | pedido ao Apotheca, com os dados do cadastro e aprovação |
| Memória | `atualizar_memoria` | registra o que o agente aprendeu |
| Web | busca e leitura de páginas | num navegador próprio |

As respostas da terminologia trazem o veredito da base oficial, para o agente dizer quando uma informação foi confirmada e quando não foi encontrada.

## Aprovação do médico

Três ferramentas mudam algo fora da pasta e só rodam depois que o médico confirma na conversa: `agenda_alterar`, `pagamento_alterar` e `prescrever`.

```mermaid
sequenceDiagram
  participant M as Médico
  participant P as PatientAgent
  participant A as Agenda
  M->>P: "remarca para quinta às 15h"
  P->>A: lê os horários
  P-->>M: proposta de mudança, aguardando aprovação
  alt aprova
    M->>P: aprovar
    P->>A: remarca
    P-->>M: feito
  else recusa
    M->>P: recusar
    P-->>M: nada foi alterado
  end
```

A aprovação pode ser dada na interface do WSK ou na página do médico, que fala com o mesmo agente.

## Memória

```mermaid
flowchart LR
  subgraph escreve[Lê e escreve]
    wsk[(wsk-patients<br/>memória do PatientAgent)]
    md[MEMORY.md<br/>seção do WSK]
  end
  subgraph le[Somente leitura]
    wtm[(wtm<br/>transcrições)]
    wsm[(wsm-patients<br/>documentação)]
    wls[(wls-patients<br/>linguagem)]
    cli[(dr-clientes<br/>cadastro e conversa)]
  end
  pa[PatientAgent] <--> wsk
  pa <--> md
  wtm --> pa
  wsm --> pa
  wls --> pa
  cli --> pa
```

A chave é a mesma em todos os serviços: o nome da pasta do paciente. O PatientAgent escreve só na memória dele e numa seção própria do arquivo de memória da pasta, sem tocar no resto do arquivo. As memórias dos outros serviços são apenas consultadas.

## Conferência da pasta

A cada três horas, o agente de cada pasta que recebeu arquivo novo confere a própria pasta e vê o que cada consulta tem.

```mermaid
flowchart TD
  ini([Cron: pastas alteradas nas últimas 7 horas]) --> cons[Para cada consulta da pasta]
  cons --> audio{Há áudio?}
  audio -->|não| trans
  audio -->|sim| temT{Há transcrição?}
  temT -->|não| rec1{Consulta dos últimos 7 dias<br/>e menos de 2 tentativas?}
  rec1 -->|sim| wtm[Envia ao WTM<br/>que depois chama o WSM]
  rec1 -->|não| conta1[Só registra o que falta]
  temT -->|sim| trans{Há documentação pronta<br/>ou em andamento?}
  trans -->|sim| ok([Nada a fazer])
  trans -->|não| rec2{Recente e<br/>menos de 2 tentativas?}
  rec2 -->|sim| wsm[Envia a transcrição ao WSM]
  rec2 -->|não| conta2[Só registra o que falta]
```

Detalhes que evitam trabalho repetido:

- **Janela de 7 horas** para pastas alteradas: são duas rodadas do cron mais folga, então se uma rodada falhar a seguinte ainda pega a pasta.
- **Áudios de mesmo tamanho** na mesma consulta contam como um só (cópia).
- **Documentação em andamento.** Um arquivo recente na pasta de documentação, ainda sem o manifesto, conta como geração em curso por até 3 horas.
- **A fonte da documentação é sempre a transcrição**, nunca o áudio.
- O registro da rodada leva só contagens, sem nomes.

## Documentos do paciente

O PatientAgent é o **dono da gravação** dos documentos do paciente, numa pasta com tipos fixos.

```
patients/{slug}/
├── MEMORY.md
├── AAAA-MM-DD_n/            pastas de consulta (não entram na regra abaixo)
├── arquivos/
│   ├── receitas/
│   ├── exames/              pedidos e resultados
│   ├── atestados/           atestado, encaminhamento, laudo, relatório
│   ├── recibos/
│   ├── outros/
│   └── enviados/AAAA-MM-DD/ o que o paciente manda pela página dele
└── .trash/                  o que saiu da pasta
```

Os outros workers gravam e leem por RPC, sem modelo no meio. Duas regras valem para todos:

- **Nada é sobrescrito.** Um nome repetido ganha um número no fim.
- **Nada é apagado de vez.** Mover manda o original para a lixeira.

Os nomes de arquivo são normalizados (sem acento, caracteres seguros, até 120 caracteres, mantendo a extensão) e recebem a data na frente.

## A2A

Cada PatientAgent atende pelo protocolo **A2A** (Agent2Agent, JSON-RPC 2.0 sobre HTTP), com o cartão do agente e as operações de enviar mensagem e consultar tarefa.

```mermaid
sequenceDiagram
  participant O as Outro agente
  participant W as Worker
  participant P as PatientAgent do paciente
  participant F as Agente filho (contextId)
  O->>W: GET .../a2a/.well-known/agent-card.json
  W-->>O: cartão do agente
  O->>W: POST .../a2a  message/send (contextId)
  W->>W: confere que a pasta do paciente existe
  W->>P: a2aEnviar
  P->>F: abre ou retoma a conversa deste contextId
  F->>F: turno completo, sem as ferramentas que pedem aprovação
  F-->>P: resposta
  P->>P: guarda a tarefa
  P-->>O: tarefa concluída
  O->>W: POST .../a2a  tasks/get
  W-->>O: tarefa
```

- **Cada contexto é uma conversa própria**, num agente filho da mesma classe, com as mesmas ferramentas e a mesma memória do paciente, sem se misturar com a conversa do médico.
- **Sem aprovação humana, sem a ferramenta.** As ferramentas que pedem a confirmação do médico ficam fora de um turno A2A.
- **Sem fluxo contínuo.** Cada mensagem roda um turno completo e devolve a tarefa já terminada.
- **Limites.** Corpo de até 1 MB e texto de até 200 mil caracteres.
- O registro de cada chamada não leva conteúdo clínico.

## Modelos

O médico escolhe o modelo da conversa. Todos usam as mesmas ferramentas, e cada um tem o seu orçamento de contexto.

| Família | Modelos | Onde roda |
|---|---|---|
| Abertos | GLM 5.3 (padrão), DeepSeek V4.1 Flash, Inkling 2 Small | Workers AI |
| Claude | Opus 5.5, Sonnet 5.5, Haiku 5.5 | AI Gateway |
| Grok | Grok 4.7 | AI Gateway |
| Gemini | 4 Hydrogen, Argon, Carbon, Neon | Vertex AI, direto |

O fluxo de cada provedor é convertido para os mesmos eventos simples que a interface entende: início, raciocínio, texto, fim ou erro.

## A interface

A interface do WSK é um chat privado sobre as pastas, com dois modos: a conversa com o agente de um paciente e a busca geral em todas as pastas. Ao lado da conversa há um **canvas** que abre o que o agente produz ou encontra:

- **documento**: editor de texto, com exportação para Markdown, PDF, Word e apresentação;
- **PDF** e **slides**: visualização na própria tela;
- **página da web**: leitura em modo leitura, com captura.

Documentos salvos e anexos enviados pelo médico vão para a pasta do paciente. Anexos de até 500 MB são aceitos; áudio vai para a pasta da consulta.

## Pontos de acesso

### HTTP

| Rota | O que faz |
|---|---|
| `GET /api/patients` | pastas de paciente |
| `GET /api/models` | modelos disponíveis |
| `POST /api/ask` | busca geral em todas as pastas, com resposta em fluxo |
| `GET /api/patients/<id>/files[/caminho]` | lista ou lê um arquivo da pasta |
| `POST /api/patients/<id>/documentos` | salva um documento do editor (Markdown, PDF, Word ou apresentação, até 25 MB) |
| `PUT /api/patients/<id>/anexos/<nome>` | envia um anexo |
| `POST /api/web/read`, `/api/render/pdf` | lê uma página pública; gera PDF |
| `/agents/patient-agent/<slug>` | conversa com o PatientAgent (WebSocket do Agents SDK) |
| `/agents/patient-agent/<slug>/a2a` | A2A |

### RPC para outros workers (`WskRPC`)

| Método | Para quê |
|---|---|
| `listPatients()`, `buscarPaciente(termo)` | achar o paciente |
| `perguntarAoPaciente(slug, pergunta)` | uma pergunta ao PatientAgent, sem interface |
| `dadosParaReceita(slug)` | os dados do cadastro que uma receita exige |
| `tiposArquivo()` | os tipos da pasta de documentos |
| `guardarArquivo(pedido)` | grava um documento, sem sobrescrever |
| `listarArquivos(slug, tipo)`, `lerArquivo(slug, key)` | lê os documentos |
| `moverArquivo(slug, key, tipoDestino)` | muda de tipo; o original vai para a lixeira |
| `models()`, `lccStatus()` | modelos e estado da terminologia |

## Ligações com a plataforma

| Serviço | O que o WSK pede a ele |
|---|---|
| [WTM](https://github.com/myselfgus/WorkerTranscribeMeeting) | transcrições |
| [WSM](https://github.com/myselfgus/WorkerScribeMeetings) | documentação da consulta |
| [Sema](https://github.com/myselfgus/StageSemiolex) | painel linguístico e leitura do caso |
| [Utente](https://github.com/myselfgus/StageUsager) | cadastro e gravações pendentes |
| [Agenda](https://github.com/myselfgus/StageSchedular) | horários e pagamentos |
| [LCC](https://github.com/myselfgus/LinguisticClinicalCorpus) | terminologia oficial |
| [Apotheca](https://github.com/myselfgus/apotheca) | receitas e documentos assinados |

Quem chama o WSK: o [Praticien](https://github.com/myselfgus/StagePraticien) (conversa com o agente e arquivos), o Utente (arquivos enviados e memória do paciente) e o Apotheca (dados para a receita).

## Segurança e privacidade

- **Um agente por paciente.** Cada agente só alcança a pasta do próprio paciente.
- **Guarda de paciente.** Um pedido para um paciente sem pasta é recusado antes de criar ou acordar qualquer agente. O identificador é um único segmento de pasta, sem `/`, sem `..` e sem caracteres de controle.
- **Aprovação.** Mudanças de agenda, de pagamento e prescrições exigem a confirmação do médico, e ficam fora do A2A.
- **Memórias alheias** são somente lidas.
- **Nada é sobrescrito nem apagado de vez.**
- **Páginas de fora.** A leitura de páginas recusa endereços internos e privados, inclusive em cada salto de redirecionamento, e só recebe o endereço digitado pelo médico.
- **Registros** levam o caminho sem o identificador do paciente e sem nomes de arquivo.
- **Entrada.** O worker não faz login por conta própria: o controle de acesso é feito na borda, na frente dele.

Este repositório não contém dados de pacientes. Nomes e exemplos em testes são fictícios.

## Recursos e dados

Onde este Worker guarda dados e o que ele usa da Cloudflare, lido do `wrangler.jsonc`.

```mermaid
flowchart LR
  W(["Worker<br/>wsk"])
  W --- r1[("R2<br/>wai-bucket")]
  W --- r2{{"Durable Object<br/>PatientAgent"}}
  W --- r3["Workers AI"]
  W --- r4["Agent Memory"]
  W --- r5["AI Search"]
  W --- r6["Browser Rendering"]
  W --- r7["Secrets Store"]
  W --- r8["Arquivos estáticos"]
  W --- r9["Cron"]
```

| Recurso | Nome | Binding |
|---|---|---|
| R2 | `wai-bucket` | `BUCKET` |
| Durable Object | `PatientAgent` | `PatientAgent` |
| Workers AI | — | — |
| Agent Memory | — | — |
| AI Search | — | — |
| Browser Rendering | — | — |
| Secrets Store | — | — |
| Arquivos estáticos | — | — |
| Cron | — | — |

## Tecnologia

| Camada | Escolha |
|---|---|
| Execução | Cloudflare Workers, TypeScript |
| Agente | Agents SDK com Think, Durable Objects com SQLite |
| Modelos | Workers AI, AI Gateway (Claude, Grok), Vertex AI (Gemini) |
| Memória e busca | Agent Memory, AI Search |
| Arquivos | R2 |
| Navegador | Browser Rendering |
| Interface | React e Vite |
| Rotina | Cron Triggers |

## Comandos

| Comando | O que roda |
|---|---|
| `npm run types` | `wrangler types` |
| `npm run typecheck` | `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.client.json` |
| `npm run test` | `vitest run` |
| `npm run build` | `vite build` |
| `npm run check` | `npm run typecheck && npm test && npm run build && wrangler deploy --dry-run` |
| `npm run deploy` | `npm run build && wrangler deploy` |

Nesta cópia, os endereços e identificadores do `wrangler.jsonc` são exemplos. Para publicar, é preciso trocar pelos da própria conta Cloudflare.

## Estrutura do repositório

```
src/
  server.ts           entrada do worker, cron, busca geral e WskRPC
  routes.ts           rotas de arquivos, documentos, anexos, web e PDF
  patient-agent.ts    PatientAgent
  a2a.ts              Agent2Agent
  conferencia.ts      conferência da pasta
  arquivos.ts         documentos do paciente
  patient-files.ts    leitura da pasta e seção do WSK na memória
  context.ts          escolha do contexto inicial
  files-api.ts        caminhos seguros
  siblings.ts         ferramentas ligadas ao WTM, WSM, Sema e Utente
  agenda.ts           agenda e pagamento
  lcc.ts              terminologia
  browser.ts          leitura de páginas e PDF
  models.ts, vertex.ts, stream.ts   modelos e conversão do fluxo
  client/             interface: chat, canvas e barra lateral
design/               notas do design system
test/                 testes
```

## Testes

Os testes cobrem o A2A, a conferência da pasta, os documentos e anexos, as rotas, as ligações com os outros serviços, a agenda, a leitura de páginas, os exportadores e o layout da interface. As regras da conferência e dos arquivos ficam em funções puras, testadas sem rede.

## Sobre esta cópia pública

- **Estado do código:** igual ao da fonte em 08/12/2026 (commit `c6d3de2` da fonte).
- **O que muda em relação à fonte:** 8 arquivos, em que endereços e identificadores de implantação foram trocados por exemplos. Os outros arquivos de código são idênticos, um a um.
- **O que não vem:** o histórico de commits, que fica na fonte.
- **Uso:** público para leitura; todos os direitos reservados. Veja [LICENSE](LICENSE).

## Autoria

Criado e mantido por **Gustavo Mendes e Silva** (IREAJE). Contato: doctor@drgustavomendes.com.

<p align="center"><img src="docs/marca/utente.svg" alt="" width="28"><br><sub>WSK · PatientAgent</sub></p>
