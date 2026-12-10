# "Criar com IA" no carrossel — imagens e vídeos pelo DMS Graph

Pedido do dono em 09/12/2026: criar mídias para o carrossel da tela de descanso com o DMS Graph,
com um botão de IA, a sugestão do pedido (levando em conta o tema e as mídias que já estão no
catálogo, ou as que a pessoa envia) e, em 10/12, também o vídeo. Protótipo v2 **aprovado em
10/12/2026 com as recomendadas** (D1–D10 e V1–V8): [`prototipo.html`](prototipo.html) (abrir no
navegador; os controles do topo são só do protótipo).

## Decisões aprovadas

### Imagem e o geral

| # | Decisão |
|---|---|
| D1 | Imagem e vídeo no mesmo trabalho. Chegam primeiro a imagem e o GIF (sem app novo no totem); o vídeo pela IA e o vídeo da loja vêm com o app novo do totem. |
| D2 | A sugestão do pedido é montada por regras do GoGeM (tema, produto do catálogo, mídia de referência e regras fixas), sem IA e sem custo. A pessoa edita, e a sugestão nunca apaga o que ela escreveu. |
| D3 | Fotos do catálogo como padrão (até 3; a 1ª é a editada), mais "Enviar fotos" e "Sem foto". O "Sem foto" avisa que a IA desenha um produto que não é o da loja. |
| D4 | A IA nunca escreve na imagem. Nome, frase e preço vão pela legenda que o tema desenha por cima; mudar a legenda não gasta franquia. |
| D5 | Sempre 2K (cerca de R$ 0,30 por imagem). |
| D6 | Criar e usar: gerente e presidente. Ligar, desligar e pedir permissão no DMS Graph: só o presidente. |
| D7 | As franquias são as da empresa (pelo CNPJ) no DMS Graph, divididas com o Regem e o Liame: imagens por unidade e vídeo pela IA em segundos. Nascem em zero até a DMS liberar. Nada roda sozinho. |
| D8 | "Usar no carrossel" põe a mídia no fim da lista como "Não salva"; os totens só recebem no "Salvar aparência". O servidor copia a mídia para o armazenamento do GoGeM: o totem nunca lê do DMS Graph. |
| D9 | O que não foi usado fica 7 dias em "Criadas com IA"; fechar a gaveta não perde o que já foi pago. "Descartar" pede confirmação. Uma tabela guarda quem pediu o quê. |
| D10 | O botão fica no editor "Mídias do carrossel" (Configurações · Aparência › Tela de descanso), ao lado de "Adicionar". |

### Vídeo

| # | Decisão |
|---|---|
| V1 | Três jeitos na mesma gaveta: animar com IA, movimento simples (GIF, grátis) e vídeo da loja. |
| V2 | O vídeo pela IA parte de UMA imagem (foto do catálogo, imagem criada com IA ou mídia do carrossel), para o produto ser o da loja. |
| V3 | 4, 6 ou 8 segundos, com 6 marcado e o preço de cada um ao lado. |
| V4 | Sem som: o pedido diz "sem som", e o totem toca mudo de qualquer jeito. |
| V5 | O vídeo toca até o fim e passa para a próxima mídia; o intervalo vale para as fotos. |
| V6 | Cada vídeo leva uma capa, publicada no lugar da foto: o totem antigo, o fraco e o com "Animações: Desligado" mostram a capa. Nenhum totem fica com o slide quebrado. |
| V7 | O vídeo da loja entra só pela gaveta, pelo ajuste do DMS Graph (9:16, até 15 s, comprimido, sem os dados do celular). O "Adicionar" continua só de fotos e GIF. |
| V8 | O formato segue o tema, como a imagem: vertical nos temas de tela cheia, quadrado nos de produto no centro. O quadrado no vídeo pela IA é **[a confirmar]** no teste do DMS Graph; se o modelo não aceitar, sai vertical e o tema recorta o meio. |

## Fases

| Fase | O que entrega | Onde | Banco | App do totem |
|---|---|---|---|---|
| G0 | O GoGeM no clique do DMS Graph e a ferramenta `criar_video` na porta do Graph. | DMS Graph e DMS ID | no Graph | não |
| G1 | O cartão "DMS Graph" em Integrações: ligar pelo clique, a volta, a situação com as permissões e as duas franquias, desligar. | GoGeM: servidor e painel | `graph_ligacoes`, `graph_clique_pedidos` e `tenants.cnpj` | não |
| G2 | A gaveta com "Imagem" e o GIF: a sugestão, criar e editar pelo Graph, a prévia no tema, "Usar no carrossel" e as criadas por 7 dias. | GoGeM: servidor e painel | as criações (quem, o pedido, a mídia, quando) | não |
| G3 | O "Vídeo" na gaveta: animar com IA e o vídeo da loja, o envio de MP4 com a capa, e o totem tocando vídeo. | GoGeM: servidor, painel e totem | a mídia ganha a capa e o tipo | sim, testado na Tinker Board |

As três fases do GoGeM vão num ramo só (`feat/graph-carrossel`) e numa PR única no fim.

## G1 — como ficou

- **Servidor** (`apps/api/src/integracoes/graph/`):
  - `graph.regras.ts`: a configuração pela env, as permissões que o GoGeM pode ter (`imagens.editar`
    necessária; `imagens.criar`, `videos.criar` e `videos.ajustar` opcionais) e as conferências da
    volta.
  - `graph-clique.service.ts`: abrir o pedido no Graph (PKCE S256, `state` guardado só como resumo,
    o verificador cifrado), concluir a volta (o pedido vale uma vez e só para quem o abriu, o `iss`
    conferido, a ligação cifrada com a chave dos segredos e a troca numa transação) e desligar.
  - `graph-porta.service.ts`: o cliente MCP do pacote comum do Hub (`src/dms/integracao-dms.ts`, cópia
    exata, fora do lint) com o token do DMS ID e o cabeçalho `DMS-Ligacao`. Se o Graph diz que a
    ligação não vale mais, ela é marcada como desligada pelo Graph.
- **Banco** (migration `20261210000000_graph_ligacao`):
  - `graph_ligacoes`, com o índice único parcial `graph_ligacoes_uma_viva`: uma ligação viva por
    empresa;
  - `graph_clique_pedidos`;
  - `tenants.cnpj`: o presidente informa uma vez, na janela de ligar. A conta da empresa no Graph
    nasce e é achada pelo CNPJ.
- **Rotas** (`/integracoes/graph`):
  - `GET` (gerente e acima) mostra a situação;
  - `POST cnpj`, `POST ligar`, `POST volta` e `POST desligar` são só do presidente.
- **Painel**:
  - o cartão "DMS Graph" em Integrações (`components/integracoes/cartao-dms-graph.tsx`), com os
    estados não ligado, falta permissão, ligado com as duas franquias e desligado no DMS Graph;
  - a volta em `/integracoes/graph/volta`.
- **Variáveis**:
  - `GOGEM_GRAPH_LIGADO=true` liga o recurso; sem ela, o cartão não aparece;
  - `GOGEM_GRAPH_MCP_URL` é opcional (o padrão é o de produção);
  - vale o mesmo aplicativo do DMS ID (`DMS_ID_*`), a `GOGEM_CHAVE_DOS_SEGREDOS` e o
    `GOGEM_PAINEL_URL`;
  - o exemplo está em `apps/api/.env.example`.

## G2 — como ficou

- **Servidor** (`apps/api/src/integracoes/graph/`):
  - `graph-criacao.regras.ts`: a conferência do pedido na borda. O `dados` em JSON (até 20 KB, campo
    desconhecido recusado pelo nome), a origem (`catalogo`, `upload` ou `sem`) com as combinações que
    valem para cada uma, até 3 fotos contando a referência, o tipo da foto pelos bytes, 5 MB cada e
    12 MB somadas, o pedido sem caractere de controle (2.000 letras com foto, 4.000 sem foto), a
    referência só `https`, e a chave da tentativa. O serviço confere ainda que a referência (e a base
    do GIF que vem do carrossel) é uma imagem do carrossel SALVO ou uma criada pela própria empresa,
    e que a criada que está no carrossel salvo não se descarta.
  - `graph-criacao.service.ts`: a ordem de sempre. A linha da tentativa reservada pela chave
    (`graph_criacoes`, única por empresa) antes de chamar o Graph; a chave que vai ao Graph é a da
    linha (`gogem-<id>`), então "Tentar de novo" e a tentativa que parou no meio nunca cobram duas
    vezes; o resultado copiado para o armazenamento do GoGeM (o totem nunca lê do Graph, D8); a falha
    fecha a linha `falhou` com o motivo, e a mesma chave pode tentar de novo. As recusas do Graph
    viram um `motivo` que a tela entende (`recusa`, `franquia`, `ocupado`, `criando`, `ligacao`,
    `permissao`, `graph`).
  - `baixar-imagem.ts`: as fotos do catálogo e a referência baixadas com proteção. Só `https`, o
    endereço conferido na hora da conexão (IPv4 e IPv6 internos, inclusive o IPv4 dentro do IPv6, que
    o `URL` do Node reescreve em hexadecimal), sem seguir redirecionamento, com tamanho e prazo.
  - A limpeza dos 7 dias roda ao ler a lista, poucas por vez e só da própria empresa: as descartadas e
    as vencidas perdem o arquivo, menos as que estão no carrossel salvo.
- **Banco** (migration `20261210010000_graph_criacoes`): `graph_criacoes`, com a chave única por
  empresa e o índice por data. Isolada por empresa pelo middleware.
- **Rotas** (`/graph/criacoes`, gerente e acima): `GET` (as criações dos últimos 7 dias),
  `POST imagem` (formulário com `dados` e até 3 `fotos`), `POST gif` e `DELETE :id` (descartar).
- **Painel**:
  - o quadro "Criar com IA" ao lado de "Adicionar", em Configurações › Aparência › Mídias do
    carrossel (`components/criar-com-ia/`). Só aparece para quem edita a aparência e com o DMS Graph
    neste servidor; diz a situação (ligue o Graph, falta permissão, sem franquia, acabaram as do mês,
    criando) e quantas criadas faltam usar;
  - a gaveta (`components/ui/gaveta.tsx`, a primeira do painel) com "Imagem" e "Vídeo". Na imagem:
    de onde partir (fotos do catálogo, enviar fotos ou sem foto), seguir o estilo de uma mídia do
    carrossel, o pedido montado pelo GoGeM pelo tema (sem IA e sem custo) com os detalhes de um
    toque, o formato do tema e a legenda. No vídeo: só o movimento simples (GIF), a partir de um
    produto, de uma criada ou de uma mídia do carrossel;
  - as criadas com a prévia no tema, "Usar no carrossel" (entra no fim, com "IA" e "Não salva" até
    salvar a aparência) e "Descartar" com a confirmação;
  - a franquia do mês no rodapé, que anda com a resposta do Graph sem ler de novo.
- **Testes**: as regras e a proteção do download (25), o serviço com o banco em memória (30), a
  migration e o isolamento num Postgres de verdade (4, com `GRAPH_PG_URL`) e a gaveta no painel (11).
  No painel, o envio de fotos é conferido na saída do cliente da API: o jsdom não entrega o arquivo
  ao dublê de rede.

**Diferenças do protótipo:**

- A prévia no totem é simplificada: o formato do tema, a mídia cobrindo e a legenda embaixo. Não
  desenha o resto da tela de cada tema.
- No "Vídeo", "Animar com IA" e "Vídeo da loja" aparecem como "em breve": entram na G3.

## Custos (estimados; o teste real do G0 confirma)

- Imagem 2K: cerca de R$ 0,30 e conta 1 na franquia de imagens.
- Vídeo pela IA: cerca de R$ 1,70 (4 s), R$ 2,50 (6 s) e R$ 3,40 (8 s), estimado pelo teste real de
  3 s (US$ 0,21). Conta os segundos na franquia de vídeo.
- GIF e vídeo da loja: sem custo de IA.
- O que o criador recusa ou que falha não conta.
