// ==UserScript==
// @name         Filtro YouTube
// @namespace    http://tampermonkey.net
// @version      1.5
// @description  Filtro de conteúdo do YouTube: grade limpa, cota por canal, limite de Shorts, pulo de anúncio.
// @updateURL    https://raw.githubusercontent.com/Fabricio1949/filtro-youtube-config/main/filtro-nucleo.js
// @downloadURL  https://raw.githubusercontent.com/Fabricio1949/filtro-youtube-config/main/filtro-nucleo.js
// @match        *://www.youtube.com/*
// @match        *://m.youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  let ttPolicy;
  if (window.trustedTypes && window.trustedTypes.createPolicy) {
    try { ttPolicy = window.trustedTypes.createPolicy("yt-blocker-policy", { createHTML: (s) => s }); } catch (e) {}
  }
  function safeHTML(html) { return ttPolicy ? ttPolicy.createHTML(html) : html; }

  const VERSAO_FILTRO = "1.5";
  const STORAGE_KEY_TITLES = "blockedTitleKeywords";
  const STORAGE_KEY_CHANNELS = "blockedChannelNames";
  const STORAGE_KEY_HIDE_ONLY = "hideOnlyMode";
  const STORAGE_KEY_ULTIMA_ATT_GITHUB = "ultimaAtualizacaoGithub";
  const STORAGE_KEY_COTA_CANAL = "cotaCanalHistorico";
  const STORAGE_KEY_COTA_BLOQUEIO = "cotaCanalBloqueioAte";
  const STORAGE_KEY_COTA_TITULOS = "cotaTitulosVistos";

  // =========================================================
  // CONFIGURAÇÃO DE ATUALIZAÇÃO REMOTA VIA GITHUB
  // =========================================================
  // Como montar (uma vez só):
  //   1. Crie um repositório no GitHub (pode ser público — só vai ter
  //      palavra-chave e nome de canal, nada sensível). Pode ser pelo
  //      app do celular mesmo.
  //   2. Crie 2 arquivos de texto simples nele, ex: titulos.txt e
  //      canais.txt, um item por linha.
  //   3. Abra cada arquivo no GitHub, clique em "Raw", e copie a URL
  //      (algo como https://raw.githubusercontent.com/SEU_USUARIO/
  //      SEU_REPO/main/titulos.txt) e cole abaixo.
  //   4. Pra atualizar de longe: edite o arquivo direto pelo app do
  //      GitHub ou pelo site, no celular ou no computador — o script
  //      busca o conteúdo mais recente automaticamente.
  //   Se preferir repositório PRIVADO, dá pra usar um token de acesso
  //   pessoal do GitHub (Settings > Developer settings > Personal
  //   access tokens, com permissão só de leitura) e trocar a função
  //   buscarConteudoGitHub abaixo pra mandar o header
  //   "Authorization: token SEU_TOKEN" — não configurei isso por
  //   padrão pra manter simples, já que o conteúdo não é sensível.
  const GITHUB_URL_TITULOS = "https://raw.githubusercontent.com/Fabricio1949/filtro-youtube-config/refs/heads/main/titulos.txt";
  const GITHUB_URL_CANAIS = "https://raw.githubusercontent.com/Fabricio1949/filtro-youtube-config/refs/heads/main/canais.txt";
  const GITHUB_ATUALIZAR_A_CADA_MS = 10 * 60 * 1000; // 10 minutos
  const GITHUB_ATIVO = GITHUB_URL_TITULOS !== "COLE_AQUI_A_URL_RAW_DO_ARQUIVO_DE_TITULOS";

  let processedKeywordSets = [];
  let blockedChannelNamesRaw = [];      // como o usuário digitou (pra reexibir na textarea)
  let blockedChannelNamesPreparados = []; // { normal, slug } — usado na comparação
  let lastRightClickedName = null;
  let lastRightClickedTitle = null;
  let hideOnlyMode = false;

  // ===========================================================
  // NORMALIZAÇÃO DE NOME DE CANAL (correção do bug de bloqueio)
  // ===========================================================
  // Compara em duas formas ao mesmo tempo: "normal" (minúsculo, sem
  // acento, com espaço) e "slug" (igual, mas sem espaço nenhum) —
  // assim bate tanto se você digitar o nome de exibição ("Canal Da
  // Vovó") quanto o handle ("canaldavovo").
  function normalizarTexto(txt) {
    if (!txt) return "";
    let t = txt.toLowerCase();
    t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    t = t.replace(/^@/, "");
    t = t.replace(/\s+/g, " ").trim();
    return t;
  }
  function prepararTermoCanal(bruto) {
    const normal = normalizarTexto(bruto);
    return { normal, slug: normal.replace(/\s+/g, "") };
  }
  function nomeDoCanalBateComBloqueados(nomesBrutos) {
    if (!nomesBrutos || !nomesBrutos.length || !blockedChannelNamesPreparados.length) return false;
    const candidatos = nomesBrutos.map(prepararTermoCanal);
    return candidatos.some((cand) =>
      blockedChannelNamesPreparados.some((bloq) => {
        if (!cand.normal || !bloq.normal) return false;
        const bateNormal = cand.normal.includes(bloq.normal) || bloq.normal.includes(cand.normal);
        const bateSlug = cand.slug.includes(bloq.slug) || bloq.slug.includes(cand.slug);
        return bateNormal || bateSlug;
      })
    );
  }

  // ===========================================================
  // MOTOR HEURÍSTICO (pesos — camada adicional além do bloqueio manual)
  // ===========================================================

  const FiltroHeuristico = (function () {
    function normalizar(texto) {
      if (!texto) return "";
      let t = texto.toLowerCase();
      t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      t = t.replace(/-/g, " ");
      t = t.replace(/[^\w\s]/g, " ");
      t = t.replace(/(.)\1{2,}/g, "$1$1");
      t = t.replace(/\s+/g, " ").trim();
      return t;
    }

    const RELIGIOSO = {
      generico: { peso: 1, termos: ["profecia", "profecias", "profetico", "profetica", "deus", "jesus", "igreja", "fe", "biblia"] },
      revelacaoFamilia: { peso: 4, termos: ["revelacao", "revelacoes", "revelou", "revelando", "revelar", "revelado", "revelada", "revelados", "reveladas", "revele", "revelarei", "revelara", "revelaram", "revelaria"] },
      revelacaoReligiosa: { peso: 2.5, termos: ["revelacao divina", "revelacao de deus", "revelacao biblica", "revelacao profetica", "deus revelou", "deus me revelou", "deus esta revelando", "foi revelado", "foi revelada", "visao de deus", "visao profetica", "mensagem de deus", "mensagem profetica", "mensagem do ceu", "mensagem divina"] },
      revelacaoFutura: { peso: 5, termos: ["deus revelou o que vai acontecer", "deus revelou o futuro", "deus mostrou o futuro", "deus mostrou o que vai acontecer", "deus revelou o que acontecera", "jesus revelou", "jesus mostrou", "visao do futuro", "sonho profetico", "sonho revelador", "sonho de deus"] },
      apocalipse: { peso: 4, termos: ["arrebatamento", "arrebatamento secreto", "fim dos tempos", "fim do mundo", "ultimos dias", "ultimo dia", "grande tribulacao", "tribulacao", "anticristo", "anti cristo", "marca da besta", "numero da besta", "666", "armagedom", "apocalipse", "juizo final", "volta de jesus", "volta de cristo", "segunda vinda", "segunda volta", "vinda de cristo", "retorno de jesus", "retorno de cristo", "sinais do fim", "sinais dos tempos", "sinais da volta", "sinais da vinda", "sinais profeticos", "sinais biblicos", "profecia do fim", "profecia dos ultimos dias"] },
      profeciaCombinada: { peso: 4, termos: ["profecia biblica", "profecia sobre o futuro", "profecia sobre o fim", "profecia se cumprindo", "profecia esta se cumprindo", "profecia vai acontecer"] },
      alertaMedo: { peso: 3, termos: ["alerta urgente", "alerta espiritual", "alerta de deus", "aviso de deus", "aviso urgente", "atencao urgente", "cuidado espiritual", "nao ignore isso", "nao assista", "pare agora", "deus esta avisando", "deus esta alertando", "deus mandou avisar", "deus quer te avisar", "antes que seja tarde", "antes que seja tarde demais", "isso nao e coincidencia", "nao aconteceu por acaso"] },
      guerraEspiritual: { peso: 3, termos: ["guerra espiritual", "batalha espiritual", "batalha contra o inimigo", "ataque espiritual", "ataques espirituais", "ataque do inimigo", "espirito maligno", "espiritos malignos", "espirito imundo", "opressao espiritual", "inimigo esta agindo", "satanas esta agindo", "satanas esta atacando", "obra do inimigo", "armadilha do inimigo"] },
      demonios: { peso: 2, termos: ["demonio", "demonios", "demoniaco", "demoniaca", "satanas", "diabo", "possessao", "possesso", "legiao", "encosto espiritual"] },
      demoniosContextualizados: { peso: 4, termos: ["demonio na sua casa", "demonios na sua vida", "demonio esta agindo", "ataque de demonio"] },
      bruxaria: { peso: 4, termos: ["pombagira", "pomba gira", "feiticeira", "feiticeiro", "feitico", "feiticaria", "bruxa", "bruxo", "bruxaria", "macumba", "macumbeiro", "macumbeira", "maldicao", "amaldicoado", "amaldicoada", "magia negra", "ocultismo", "ocultista"] },
      linguagemChamativaPessoal: { peso: 1, termos: ["guerreira", "doida", "mulamba"] },
      amarracao: { peso: 3, termos: ["amarracao", "amarracao amorosa", "desfazer amarracao", "amarracao desfeita", "trabalho de amarracao", "feitico de amor", "ervas magicas", "amarracao do amor", "quebrar amarracao"] },
      invejaEspiritual: { peso: 3, termos: ["inveja espiritual", "sinais de inveja", "alvo de inveja", "ataque de inveja", "inveja sobre voce", "inveja na sua casa", "inveja no seu relacionamento", "sofrendo inveja", "inveja contra voce", "vitima de inveja"] },
      vigilanciaMistica: { peso: 5, termos: ["homem te vigiando", "homem te observando", "tem um homem te vigiando", "tem um homem te observando", "alguem te observando", "voce esta sendo observada", "voce esta sendo vigiada", "ele esta te observando", "ele vai te procurar", "tem alguem de olho em voce", "esse homem esta te observando", "um homem te observando", "vigiando tua casa", "te vigiando", "alguem esta de olho em voce", "tem alguem pensando em voce"] },
      culturalBaixoPeso: { peso: 0.5, termos: ["umbanda", "candomble", "exu", "orixa"] },
      pronomesContextualizados: { peso: 4, termos: ["voce esta em perigo", "voce precisa saber", "voce precisa ouvir", "voce esta sendo atacado", "voce esta sendo enganado", "sua casa esta em perigo", "sua vida esta sendo atacada", "seu inimigo esta agindo", "seus inimigos estao agindo"] }
    };

    const GOLPE_IA = {
      declaracaoDireta: { peso: 5, termos: ["vou casar com voce", "vou casar com a senhora", "quero casar com voce", "quero casar com a senhora", "vou te buscar", "estou indo te buscar", "vou ate voce", "vou te levar comigo", "onde voce esta eu vou ate voce", "eu vou te encontrar", "eu vou ate sua casa"] },
      possessaoRomantica: { peso: 4, termos: ["voce e a mulher da minha vida", "voce e minha rainha", "eu nunca vou te abandonar", "eu vou cuidar de voce", "eu te amo senhora", "senhora eu te amo", "voce merece ser amada", "eu escolhi voce", "voce e minha escolhida", "fui escolhido pra voce", "deus te escolheu pra mim"] },
      isolamentoDesqualificacaoFamilia: { peso: 5, termos: ["seu filho nao liga pra voce", "sua familia nao te da valor", "ninguem cuida de voce como eu", "seu marido nao te merece", "seu marido vai se arrepender", "eles nao sabem o que voce vale", "voce esta sozinha mas eu estou aqui"] },
      generico: { peso: 1, termos: ["eu te amo", "minha rainha", "meu amor", "voce e linda", "voce e especial"] }
    };

    const INTENSIFICADORES = { peso: 1, termos: ["urgente", "urgentemente", "chocante", "chocou", "inacreditavel", "assustador", "assustadora", "terrivel", "surpreendente", "ninguem esperava", "voce nao vai acreditar", "ultima chance", "ultimo aviso", "alerta maximo"] };

    const EXCECOES = { peso: -3, termos: ["historia do cristianismo", "historia das religioes", "historia da igreja", "estudo biblico", "teologia", "teologia crista", "arqueologia biblica", "historia biblica", "contexto historico da biblia", "documentario sobre religiao", "documentario", "antropologia", "sociologia", "pesquisa academica", "estudo academico", "universidade", "artigo cientifico", "analise historica", "contexto historico", "entrevista", "debate", "aula sobre", "stalker", "codigo penal", "artigo 147", "boletim de ocorrencia", "delegacia", "como se proteger", "direitos da vitima", "psicologo", "psicologa", "crm", "seguranca publica", "lei maria da penha", "advogado"] };

    const COMBINACOES = [
      { pares: ["profecia", "fim"], bonus: 3 }, { pares: ["profecia", "futuro"], bonus: 3 },
      { pares: ["revelacao", "futuro"], bonus: 3 }, { pares: ["revelacao", "apocalipse"], bonus: 4 },
      { pares: ["alerta", "espiritual"], bonus: 3 }, { pares: ["sinais", "fim"], bonus: 3 },
      { pares: ["demonio", "casa"], bonus: 4 }, { pares: ["demonio", "vida"], bonus: 4 },
      { pares: ["guerra", "espiritual"], bonus: 3 }, { pares: ["macumba", "voce"], bonus: 4 },
      { pares: ["feitico", "voce"], bonus: 4 }, { pares: ["vou", "buscar"], bonus: 3 },
      { pares: ["casar", "senhora"], bonus: 4 }, { pares: ["amo", "senhora"], bonus: 3 },
      { pares: ["marido", "arrepender"], bonus: 4 }, { pares: ["sozinha", "aqui"], bonus: 3 }
    ];

    const PADROES_ORDEM = [
      { antes: "revelacao", depois: "fim", bonus: 2 }, { antes: "profecia", depois: "fim", bonus: 2 },
      { antes: "deus revelou", depois: "acontecer", bonus: 3 }, { antes: "alerta", depois: "arrebatamento", bonus: 3 },
      { antes: "vou", depois: "buscar", bonus: 2 }, { antes: "casar", depois: "senhora", bonus: 2 }
    ];

    // combinação por GRUPO: basta um termo de cada lado aparecer em
    // qualquer lugar do texto — pega "termo divino" + "direcionado a
    // você" mesmo com frases diferentes das listadas em COMBINACOES
    const GRUPOS_COMBINADOS = [
      {
        grupoA: ["deus", "jesus", "revelacao", "revelou", "revelando", "revelado", "revelada", "profecia", "profetica", "mensagem de deus", "palavra de deus", "confirmacao de deus", "recado do ceu", "aviso de deus", "alerta de deus", "guerreira de deus", "guerreiro de deus", "palavra profetica"],
        grupoB: ["pra voce", "pra tua vida", "pra sua vida", "e o seu", "diretamente pra voce", "hoje pra voce", "pra voce hoje", "e pra voce", "pra voce guerreira", "pra voce guerreiro"],
        bonus: 5
      },
      {
        grupoA: ["sinais", "sintomas", "sintoma", "energia", "olho gordo", "atacando", "atacada"],
        grupoB: ["inveja", "invejoso", "invejosa", "invejosos", "invejosas", "invejado", "invejada", "invejam"],
        bonus: 4
      }
    ];

    function contarOcorrencias(texto, termo) {
      const escaped = termo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("(?:^|\\s)" + escaped + "(?:\\s|$)", "g");
      const matches = texto.match(re);
      return matches ? matches.length : 0;
    }
    function analisarGrupo(texto, grupo, motivos) {
      let pontos = 0;
      for (const termo of grupo.termos) {
        const ocorrencias = contarOcorrencias(texto, termo);
        if (ocorrencias > 0) {
          const soma = grupo.peso * ocorrencias;
          pontos += soma;
          motivos.push(`${termo} (${soma > 0 ? "+" : ""}${soma})`);
        }
      }
      return pontos;
    }
    function analisarGruposCombinados(texto, motivos) {
      let pontos = 0;
      for (const grupo of GRUPOS_COMBINADOS) {
        const temA = grupo.grupoA.some((t) => texto.includes(t));
        const temB = grupo.grupoB.some((t) => texto.includes(t));
        if (temA && temB) {
          pontos += grupo.bonus;
          motivos.push(`grupo combinado: termo divino + direcionado a voce (+${grupo.bonus})`);
        }
      }
      return pontos;
    }
    function analisarCombinacoes(texto, motivos) {
      let pontos = 0;
      for (const combo of COMBINACOES) {
        if (combo.pares.every((p) => texto.includes(p))) {
          pontos += combo.bonus;
          motivos.push(`combinacao: ${combo.pares.join(" + ")} (+${combo.bonus})`);
        }
      }
      return pontos;
    }
    function analisarOrdemTitulo(titulo, motivos) {
      if (!titulo) return 0;
      let pontos = 0;
      for (const padrao of PADROES_ORDEM) {
        const idxAntes = titulo.indexOf(padrao.antes);
        const idxDepois = titulo.indexOf(padrao.depois);
        if (idxAntes === -1 || idxDepois === -1) continue;
        if (idxDepois <= idxAntes) continue;
        const trechoEntre = titulo.slice(idxAntes, idxDepois).split(" ").length;
        if (trechoEntre <= 12) {
          pontos += padrao.bonus;
          motivos.push(`ordem no titulo: "${padrao.antes}" antes de "${padrao.depois}" (+${padrao.bonus})`);
        }
      }
      return pontos;
    }

    // SINAIS COMBINADOS: o vídeo-armadilha não é uma palavra, é a
    // combinação — termo religioso + direcionado à pessoa + promessa/
    // alerta ou vida pessoal. Pronome sozinho NUNCA bloqueia; ele só
    // conta como o sinal "direcionado a você" quando vem com o resto.
    const SINAIS = {
      religioso: ["deus", "jesus", "cristo", "senhor", "espirito santo", "igreja", "biblia", "profecia", "profeta", "profetisa", "pastor", "pastora", "revelacao", "revelou", "revelando", "oracao", "culto", "evangelho", "milagre", "bencao", "ungido", "ungida", "arrebatamento", "apocalipse", "demonio", "satanas", "diabo", "macumba", "feitico", "pombagira", "amarracao", "inveja", "olho gordo", "guerra espiritual", "batalha espiritual", "inimigo", "ore", "orando", "mensagem de deus", "palavra de deus", "recado do ceu", "confirmacao"],
      direcionado: ["voce", "sua", "suas", "seu", "seus", "tua", "teu", "te", "ti", "pra voce", "para voce", "guerreira", "guerreiro", "filha", "filho de deus", "senhora"],
      promessaAlerta: ["vai acontecer", "vai mudar", "vai receber", "vai ser", "prepara", "prepare", "prepare se", "alerta", "aviso", "cuidado", "perigo", "urgente", "nao ignore", "nao pule", "nao assista", "pare", "escute", "ouca", "preste atencao", "antes que seja tarde", "hoje", "agora", "nessa semana", "esse mes", "esse ano", "2026", "2027", "promessa", "vitoria", "conquista", "porta aberta", "portas abertas", "quebra de maldicao", "libertacao", "cura", "restauracao"],
      vidaPessoal: ["sua vida", "tua vida", "sua casa", "tua casa", "seu lar", "sua familia", "seu marido", "sua esposa", "seu filho", "sua filha", "seus filhos", "seu casamento", "seu relacionamento", "seu caminho", "sua saude", "seu corpo", "seu nome", "seu coracao", "sua alma", "seu inimigo", "seus inimigos", "quem te inveja", "te vigiando", "te observando", "pensando em voce", "sozinha", "sozinho"]
    };
    function temSinal(texto, termos) {
      return termos.some((termo) => contarOcorrencias(texto, termo) > 0);
    }
    function analisarSinaisCombinados(texto, motivos) {
      const religioso = temSinal(texto, SINAIS.religioso);
      const direcionado = temSinal(texto, SINAIS.direcionado);
      const promessa = temSinal(texto, SINAIS.promessaAlerta);
      const vida = temSinal(texto, SINAIS.vidaPessoal);
      let pontos = 0;
      if (religioso && direcionado && (promessa || vida)) {
        pontos += 6;
        motivos.push("sinais combinados: religioso + direcionado a voce + " + (promessa && vida ? "promessa/alerta e vida pessoal" : promessa ? "promessa/alerta" : "vida pessoal") + " (+6)");
      } else if (religioso && (promessa || vida)) {
        pontos += 3;
        motivos.push("sinais combinados: religioso + promessa/vida pessoal, sem direcionamento (+3)");
      } else if (direcionado && vida && promessa) {
        pontos += 3;
        motivos.push("sinais combinados: direcionado + vida pessoal + promessa, sem termo religioso (+3)");
      }
      return pontos;
    }

    const CONFIG_PADRAO = { limiteSuspeito: 3, limiteProvavel: 5, limiteBloqueio: 6 };

    function analisarTexto(texto, opcoes) {
      const config = Object.assign({}, CONFIG_PADRAO, opcoes);
      const normalizado = normalizar(texto);
      const motivos = [];
      let pontuacao = 0;
      for (const chave in RELIGIOSO) pontuacao += analisarGrupo(normalizado, RELIGIOSO[chave], motivos);
      for (const chave in GOLPE_IA) pontuacao += analisarGrupo(normalizado, GOLPE_IA[chave], motivos);
      pontuacao += analisarGrupo(normalizado, INTENSIFICADORES, motivos);
      pontuacao += analisarGrupo(normalizado, EXCECOES, motivos);
      pontuacao += analisarCombinacoes(normalizado, motivos);
      pontuacao += analisarGruposCombinados(normalizado, motivos);
      pontuacao += analisarOrdemTitulo(normalizado, motivos);
      pontuacao += analisarSinaisCombinados(normalizado, motivos);
      pontuacao = Math.round(pontuacao * 100) / 100;
      let classificacao = "CONTEUDO_NORMAL";
      if (pontuacao >= config.limiteBloqueio) classificacao = "BLOQUEAR";
      else if (pontuacao >= config.limiteProvavel) classificacao = "PROVAVEL_SENSACIONALISMO";
      else if (pontuacao >= config.limiteSuspeito) classificacao = "SUSPEITO";
      return { pontuacao, classificacao, bloquear: pontuacao >= config.limiteBloqueio, motivos };
    }

    const PESO_FONTE = { titulo: 1.5, descricao: 0.75, canal: 0.5, hashtags: 0.6 };

    function analisarVideo(dados, opcoes) {
      const partes = [
        { texto: dados.titulo, fonte: "titulo" }, { texto: dados.descricao, fonte: "descricao" },
        { texto: dados.canal, fonte: "canal" }, { texto: dados.hashtags, fonte: "hashtags" }
      ];
      let pontuacaoTotal = 0;
      let motivosTotal = [];
      for (const parte of partes) {
        if (!parte.texto) continue;
        const resultado = analisarTexto(parte.texto, opcoes);
        const multiplicador = PESO_FONTE[parte.fonte] || 1;
        const pontosAjustados = Math.round(resultado.pontuacao * multiplicador * 100) / 100;
        pontuacaoTotal += pontosAjustados;
        if (resultado.motivos.length > 0) motivosTotal.push(`[${parte.fonte} x${multiplicador}] ` + resultado.motivos.join(", "));
      }
      const config = Object.assign({}, CONFIG_PADRAO, opcoes);
      pontuacaoTotal = Math.round(pontuacaoTotal * 100) / 100;
      let classificacao = "CONTEUDO_NORMAL";
      if (pontuacaoTotal >= config.limiteBloqueio) classificacao = "BLOQUEAR";
      else if (pontuacaoTotal >= config.limiteProvavel) classificacao = "PROVAVEL_SENSACIONALISMO";
      else if (pontuacaoTotal >= config.limiteSuspeito) classificacao = "SUSPEITO";
      return { pontuacao: pontuacaoTotal, classificacao, bloquear: pontuacaoTotal >= config.limiteBloqueio, motivos: motivosTotal };
    }

    return { normalizar, analisarTexto, analisarVideo, CONFIG_PADRAO };
  })();

  const MODO_DIAGNOSTICO = true;

  // ===========================================================
  // ESTILOS (modal, zona secreta, ocultação)
  // ===========================================================

  const HEADER_BUTTON_ID = "yt-blocker-header-btn";

  GM_addStyle(`
      #yt-blocker-settings {
          position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
          background: rgba(0,0,0,0.75); z-index: 99999; display: none;
          align-items: center; justify-content: center; font-family: "Roboto", "Arial", sans-serif;
      }
      #yt-blocker-settings-content {
          background: #282828; color: #fff; border-radius: 14px;
          padding: 24px; width: 90%; max-width: 620px;
          max-height: 88vh; overflow-y: auto; box-sizing: border-box;
          box-shadow: 0 10px 30px rgba(0,0,0,0.6);
      }
      #yt-blocker-settings-content h2 { font-size: 20px; font-weight: 600; margin: 0 0 20px 0; }
      .yt-blocker-section-title { font-size: 16px; font-weight: 600; margin: 14px 0 4px; }
      .yt-blocker-section-desc { font-size: 13px; color: #aaa; margin-bottom: 8px; line-height: 1.4; }
      .yt-blocker-textarea {
          width: 100%; height: 160px; background: #1f1f1f; color: #fff;
          border: 1px solid #555; border-radius: 8px; padding: 10px;
          font-family: monospace; font-size: 14px; resize: vertical;
      }
      .yt-blocker-settings-buttons { display: flex; justify-content: flex-end; margin-top: 20px; gap: 12px; }
      .yt-blocker-settings-btn { padding: 14px 26px; min-height: 48px; border: none; border-radius: 20px; cursor: pointer; font-weight: 600; font-size: 14px; }
      .yt-blocker-btn-cancel { background: #3a3a3a; color: #fff; }
      .yt-blocker-btn-save { background: #3ea6ff; color: #000; }
      #${HEADER_BUTTON_ID} { display: none !important; }
      @media (max-width: 480px) {
          #yt-blocker-settings-content { width: 92vw; max-height: 85vh; overflow-y: auto; padding: 16px; }
          .yt-blocker-textarea { height: 110px; }
      }
      #yt-blocker-secret-zone {
          /* centro do topo: faixa vazia do cabeçalho, longe do Voltar/logo
             (esquerda) e de Pesquisar/opções (direita) */
          position: fixed; top: 0; left: 50%; transform: translateX(-50%);
          width: 72px; height: 48px;
          z-index: 2147483647; background: transparent; touch-action: manipulation;
      }
      .yt-blocker-remove { display: none !important; }
      .yt-blocker-invisible { visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }
  `);

  // ===========================================================
  // SELETORES DE CARD (lista completa — inclui resultados de
  // canal na busca, que também precisam respeitar o bloqueio)
  // ===========================================================

  const CARD_SELECTOR = [
    "yt-lockup-view-model", "yt-lockup-metadata-view-model", "ytd-rich-item-renderer",
    "ytd-video-renderer", "ytm-rich-item-renderer", "ytm-video-with-context-renderer",
    "ytm-compact-video-renderer", "ytm-media-item", "ytm-shorts-lockup-view-model-v2",
    "ytm-shorts-lockup-view-model", "ytm-reel-item-renderer", "ytd-reel-item-renderer",
    "ytd-rich-shelf-renderer ytd-rich-item-renderer", "ytd-channel-renderer",
    "ytm-channel-renderer", "ytm-people-renderer", "ytd-people-renderer"
  ].join(", ");

  function stripQuotes(str) {
    str = str.trim();
    if (str.startsWith('"') && str.endsWith('"')) return str.slice(1, -1);
    return str;
  }

  // ===========================================================
  // MODAL DE CONFIGURAÇÕES
  // ===========================================================

  function openSettingsModal() {
    let modal = document.getElementById("yt-blocker-settings");
    if (!modal) {
      const html = `
          <div id="yt-blocker-settings">
              <div id="yt-blocker-settings-content">
                  <h2>Configurações do Filtro <span style="font-size:12px;color:#aaa;font-weight:400;">v${VERSAO_FILTRO}</span></h2>
                  <div class="yt-blocker-section-title">Bloquear por palavras no título</div>
                  <div class="yt-blocker-section-desc">Uma linha por conjunto (ex: vlog diario). Bloqueia se TODAS as palavras da linha estiverem no título. Isso é além do filtro por pontuação, que já roda automaticamente.</div>
                  <textarea id="yt-blocker-titles" class="yt-blocker-textarea"></textarea>

                  <div class="yt-blocker-section-title">Bloquear por nome de canal</div>
                  <div class="yt-blocker-section-desc">Um nome por linha (ex: MrBeast). Pode digitar o nome de exibição OU o @handle — o filtro compara dos dois jeitos agora.</div>
                  <textarea id="yt-blocker-channels" class="yt-blocker-textarea"></textarea>

                  <div class="yt-blocker-settings-buttons">
                      <button id="yt-blocker-settings-cancel" class="yt-blocker-settings-btn yt-blocker-btn-cancel">Cancelar</button>
                      <button id="yt-blocker-settings-save" class="yt-blocker-settings-btn yt-blocker-btn-save">Salvar</button>
                  </div>
              </div>
          </div>
      `;
      document.body.insertAdjacentHTML("beforeend", safeHTML(html));
      modal = document.getElementById("yt-blocker-settings");
      document.getElementById("yt-blocker-settings-cancel").onclick = () => (modal.style.display = "none");
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.style.display = "none"; });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && modal.style.display !== "none") modal.style.display = "none";
      });
      document.getElementById("yt-blocker-settings-save").onclick = saveSettings;
    }
    const stored = GM_getValue(STORAGE_KEY_TITLES, []);
    document.getElementById("yt-blocker-titles").value = stored.map(stripQuotes).join("\n");
    document.getElementById("yt-blocker-channels").value = GM_getValue(STORAGE_KEY_CHANNELS, []).join("\n");
    modal.style.display = "flex";
  }

  function saveSettings() {
    const lines = document.getElementById("yt-blocker-titles").value.split("\n").map((s) => s.trim()).filter(Boolean);
    const titles = lines.map((line) => line);
    const channels = document.getElementById("yt-blocker-channels").value.split("\n").map((s) => s.trim()).filter(Boolean);

    GM_setValue(STORAGE_KEY_TITLES, titles);
    GM_setValue(STORAGE_KEY_CHANNELS, channels);
    loadTitleKeywords();
    loadChannelNames();
    document.getElementById("yt-blocker-settings").style.display = "none";
    blockContent(true);
  }

  // Pronome/conectivo sozinho na lista manual NÃO bloqueia mais: ele é só
  // o sinal "direcionado a você" da heurística. Bloquear por "se"/"te"
  // derrubava setup, terabyte, sem, te apresenta…
  const PRONOMES_SOZINHOS = new Set(["voce", "sua", "suas", "seu", "seus", "se", "tua", "teu", "te", "ti", "eu", "ele", "ela", "meu", "minha", "nos", "lhe"]);
  function normalizarSimples(texto) {
    return (texto || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  function loadTitleKeywords() {
    const stored = GM_getValue(STORAGE_KEY_TITLES, []);
    processedKeywordSets = stored.map((entry) => {
      const clean = stripQuotes(entry);
      return entry.startsWith('"') && entry.endsWith('"')
        ? [normalizarSimples(clean)]
        : normalizarSimples(clean).split(" ").filter(Boolean);
    }).filter((set) => !(set.length === 1 && PRONOMES_SOZINHOS.has(set[0])));
  }
  // casa palavra inteira no texto normalizado, não pedaço de outra palavra
  function contemPalavra(textoNormalizado, palavra) {
    const escapada = palavra.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?:^|[^a-z0-9])" + escapada + "(?:[^a-z0-9]|$)").test(textoNormalizado);
  }
  function bateListaManual(textoBruto) {
    const texto = normalizarSimples(textoBruto);
    if (!texto) return false;
    const achado = processedKeywordSets.find((set) => set.length && set.every((k) => contemPalavra(texto, k)));
    if (achado && MODO_DIAGNOSTICO) console.debug("[Filtro][Manual] termo:", achado.join(" "), "| texto:", texto);
    return !!achado;
  }

  function loadChannelNames() {
    blockedChannelNamesRaw = GM_getValue(STORAGE_KEY_CHANNELS, []);
    blockedChannelNamesPreparados = blockedChannelNamesRaw.map(prepararTermoCanal);
  }

  // ===========================================================
  // ZONA SECRETA (5 toques no canto superior esquerdo abre config)
  // ===========================================================

  const SECRET_ZONE_ID = "yt-blocker-secret-zone";
  const TAPS_REQUIRED = 5;
  const TAP_WINDOW_MS = 2000;
  const DEBUG_MODE = true;
  // Foco do filtro: YouTube menos poluído. Em vez de tentar limpar
  // comentário ruim, some com os comentários de uma vez (vídeo e Shorts).
  const BLOQUEAR_COMENTARIOS = true;
  // Shorts não é infinito: depois desta quantidade numa sessão só, pausa
  // e pede pra sair; sair dos Shorts e entrar de novo libera outra leva.
  const LIMITE_SHORTS_SESSAO = 20;
  // O YouTube tirou o "não gostei" dos Shorts e escondeu a opção no menu
  // (⋮ > Não tenho interesse). Traz o botão de volta embaixo do Gostei:
  // um toque e ele chama a opção do próprio YouTube, pra pessoa avisar
  // que não quer mais daquele conteúdo sem caçar no menu.
  const MOSTRAR_NAO_GOSTEI_SHORTS = true;
  let tapCount = 0;
  let tapTimer = null;
  let debugLabel = null;

  function showDebug(text) {
    if (!DEBUG_MODE) return;
    if (!debugLabel) {
      debugLabel = document.createElement("div");
      debugLabel.style.cssText = "position:fixed;top:54px;left:50%;transform:translateX(-50%);z-index:9999999;background:rgba(0,0,0,0.8);color:#fff;font-size:13px;padding:5px 12px;border-radius:14px;pointer-events:none;font-family:sans-serif;";
      document.body.appendChild(debugLabel);
    }
    debugLabel.textContent = text;
    debugLabel.style.display = "block";
    clearTimeout(debugLabel._hideTimer);
    debugLabel._hideTimer = setTimeout(() => { if (debugLabel) debugLabel.style.display = "none"; }, 2500);
  }

  function registerSecretTap() {
    tapCount++;
    showDebug("Toque " + tapCount + "/" + TAPS_REQUIRED);
    clearTimeout(tapTimer);
    if (tapCount >= TAPS_REQUIRED) {
      tapCount = 0;
      showDebug("Abrindo configurações...");
      openSettingsModal();
      return;
    }
    tapTimer = setTimeout(() => { tapCount = 0; }, TAP_WINDOW_MS);
  }

  function injectHeaderButton() {
    if (document.getElementById(SECRET_ZONE_ID)) return;
    if (!document.body) return;
    const zone = document.createElement("div");
    zone.id = SECRET_ZONE_ID;
    zone.addEventListener("touchend", function (e) { e.preventDefault(); registerSecretTap(); }, { passive: false });
    zone.addEventListener("click", registerSecretTap);
    (document.documentElement || document.body).appendChild(zone);
  }

  // ===========================================================
  // EXTRAÇÃO DE DADOS DO VÍDEO/CANAL
  // ===========================================================

  function canalAtualDaPagina() {
    const candidatos = document.querySelectorAll(
      'yt-reel-channel-bar-view-model [aria-label^="Acessar o canal "], button[aria-label^="Inscreva-se em "], button[aria-label^="Inscrito em "], [aria-label^="Acessar o canal "]'
    );
    for (const el of candidatos) {
      const rect = el.getBoundingClientRect();
      // precisa estar na tela: no carrossel de Shorts os vizinhos
      // existem no DOM fora da viewport e enganariam a cota
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      const rotulo = el.getAttribute("aria-label") || "";
      const nome = rotulo.replace(/^Acessar o canal\s+/, "").replace(/^Inscreva-se em\s+/, "").replace(/^Inscrito em\s+/, "").replace(/\.$/, "").trim();
      if (nome) return nome;
    }
    return null;
  }
  function getCurrentChannelFromWatchPage() {
    const atual = canalAtualDaPagina();
    if (atual) return atual;
    const el = document.querySelector(
      "ytd-channel-name a, #channel-name a, yt-formatted-string.ytd-channel-name a, .ytd-video-owner-renderer a, [class*=\"owner\"] a[href*=\"/@\"]"
    );
    return el && el.textContent.trim() ? el.textContent.trim() : null;
  }

  function getCurrentVideoTitleFromWatchPage() {
    const el = document.querySelector("yt-formatted-string.ytd-watch-metadata#video-title, h1.ytd-watch-metadata, h2.ytVideoMetadataViewModelTitle, yt-video-metadata-view-model h2");
    return el ? el.textContent.trim() : null;
  }

  function blockCurrentChannel() {
    let name = lastRightClickedName;
    if (!name && emContextoVideoLongo()) name = getCurrentChannelFromWatchPage();
    if (!name) { showCustomConfirm("Não consegui identificar o nome do canal."); return; }
    lastRightClickedName = null;
    const current = GM_getValue(STORAGE_KEY_CHANNELS, []);
    if (current.some((c) => normalizarTexto(c) === normalizarTexto(name))) return;
    current.push(name);
    GM_setValue(STORAGE_KEY_CHANNELS, [...new Set(current)]);
    loadChannelNames();
    blockContent(true);
  }

  function blockCurrentVideo() {
    let title = lastRightClickedTitle;
    if (!title && emContextoVideoLongo()) title = getCurrentVideoTitleFromWatchPage();
    if (!title) { showCustomConfirm("Não consegui identificar o título do vídeo."); return; }
    lastRightClickedTitle = null;
    const current = GM_getValue(STORAGE_KEY_TITLES, []);
    const already = current.some((t) => stripQuotes(t).toLowerCase() === title.toLowerCase());
    if (already) return;
    current.push(title);
    GM_setValue(STORAGE_KEY_TITLES, current);
    loadTitleKeywords();
    blockContent(true);
  }

  function captureRightClick(e) {
    if (e.button !== 2) return;
    lastRightClickedName = null;
    lastRightClickedTitle = null;
    const container = e.target.closest(CARD_SELECTOR);
    if (!container) return;
    const names = container.querySelectorAll('a[href^="/@"]');
    if (names.length) lastRightClickedName = names[0].textContent.trim();
    const title = findVideoTitle(container);
    if (title) lastRightClickedTitle = title;
  }

  function findVideoTitle(container) {
    if (!container) return "";
    const h3 = container.querySelector("h3[title]");
    if (h3 && h3.title) return h3.title.trim();
    const link = container.querySelector("a.ytLockupMetadataViewModelTitle");
    if (link) return link.textContent.trim();
    const titleEl = container.querySelector('a#video-title-link, yt-formatted-string#video-title');
    if (titleEl) return titleEl.textContent.trim();
    const mobileTitle = container.querySelector(
      'h3, .compact-media-item-headline, span.yt-core-attributed-string, .media-item-headline, ' +
      '.shortsLockupViewModelHostMetadataTitle, .shortsLockupViewModelHostOutsideMetadataTitle, ' +
      '[class*="shorts-lockup"] [class*="title"], [class*="ShortsLockup"] [class*="Title"]'
    );
    if (mobileTitle && mobileTitle.textContent.trim()) return mobileTitle.textContent.trim();
    const watchLink = container.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    if (watchLink && watchLink.textContent.trim() && !/^\d{1,2}(:\d{2}){1,2}$/.test(watchLink.textContent.trim())) return watchLink.textContent.trim();
    // fonte atual do YouTube mobile: aria-label "título + canal + visualizações…"
    const rotulo = container.querySelector('[aria-label*="visualizações"], [aria-label*="visualizacoes"]');
    if (rotulo) return rotulo.getAttribute("aria-label").trim();
    return container.textContent ? container.textContent.trim().slice(0, 200) : "";
  }

  function extractHashtags(container) {
    if (!container) return "";
    const tags = container.querySelectorAll('a[href*="/hashtag/"]');
    return Array.from(tags).map((a) => a.textContent.trim()).join(" ");
  }

  function extractDescricao(container) {
    if (!container) return "";
    const el = container.querySelector('.metadata-snippet-text, yt-formatted-string#description-text, [class*="description-snippet"]');
    return el ? el.textContent.trim() : "";
  }

  // Retorna nomes BRUTOS (sem normalizar) — a normalização acontece
  // dentro de nomeDoCanalBateComBloqueados, num único lugar, pra não
  // haver duas normalizações divergentes (essa era a raiz do bug).
  function extractChannelNames(container) {
    if (!container) return [];
    const results = [];
    const handleLinks = container.querySelectorAll('a[href*="/@"]');
    handleLinks.forEach((a) => {
      const text = a.textContent.trim();
      if (text) results.push(text);
      const match = a.getAttribute("href") && a.getAttribute("href").match(/\/@([^/?&]+)/);
      if (match) { try { results.push(decodeURIComponent(match[1])); } catch (e) { results.push(match[1]); } }
    });
    const channelLinks = container.querySelectorAll('a[href*="/channel/"]');
    channelLinks.forEach((a) => {
      const text = a.textContent.trim();
      if (text) results.push(text);
    });
    container.querySelectorAll('[aria-label^="Acessar o canal "]').forEach((el) => {
      const nome = el.getAttribute("aria-label").replace(/^Acessar o canal\s+/, "").trim();
      if (nome) results.push(nome);
    });
    if (results.length === 0) {
      const nameEl = container.querySelector('[class*="channel-name"], [class*="ChannelName"], [class*="byline"], [class*="Byline"], .yt-core-attributed-string--link-inherit-color');
      if (nameEl && nameEl.textContent.trim()) results.push(nameEl.textContent.trim());
    }
    return [...new Set(results)];
  }

  function extrairHandleDaURL(pathname) {
    const matchHandle = pathname.match(/^\/@([^/?&]+)/);
    if (matchHandle) { try { return decodeURIComponent(matchHandle[1]); } catch (e) { return matchHandle[1]; } }
    const matchChannel = pathname.match(/^\/channel\/([^/?&]+)/);
    if (matchChannel) return matchChannel[1];
    return null;
  }

  // ===========================================================
  // AVALIAÇÃO HEURÍSTICA DE UM CARD
  // ===========================================================

  function avaliarCardHeuristico(container) {
    const titulo = findVideoTitle(container);
    const canais = extractChannelNames(container);
    const hashtags = extractHashtags(container);
    const descricao = extractDescricao(container);
    return FiltroHeuristico.analisarVideo({ titulo, canal: canais[0] || "", hashtags, descricao });
  }


  // Selo de IA do YouTube ("Conteúdo alterado", "Feito com IA" etc.):
  // só conta em elemento curto tipo selo/etiqueta, pra não bloquear
  // vídeo que só menciona IA na descrição ou no título.
  const PADRAO_SELO_IA = /conte[úu]do alterado|feito com ia|gerado por ia|criado com ia|como este conte[úu]do foi criado|intelig[êe]ncia artificial|altered content|ai[- ]generated|made with ai|created with ai|how this content was made/i;
  function temSeloIA(escopo) {
    if (!escopo || !escopo.querySelectorAll) return false;
    // componente em inglês da seção de divulgação de IA (captura real:
    // how-this-was-made-section-view-model / ytwHowThisWasMadeSectionViewModelHost)
    if (escopo.querySelector('how-this-was-made-section-view-model, [class*="HowThisWasMade" i]')) return true;
    const candidatos = escopo.querySelectorAll(
      '[class*="badge" i], [class*="label" i], [class*="chip" i], [class*="disclosure" i], [aria-label*="inteligência artificial" i], [aria-label*="conteúdo alterado" i], [aria-label*="criado com ia" i], [aria-label*="altered content" i], [aria-label*="created with ai" i]'
    );
    for (const el of candidatos) {
      const texto = ((el.getAttribute && el.getAttribute("aria-label")) || el.textContent || "").trim();
      if (texto.length && texto.length < 120 && PADRAO_SELO_IA.test(texto)) return true;
    }
    return false;
  }


  // ===========================================================
  // COTA POR CANAL (anti-funil): o algoritmo do YouTube treina
  // com repetição; o nosso freia. Cada vídeo assistido soma
  // 1 ponto pro canal, e o ponto "esfria" com meia-vida de
  // 6 horas (decaimento exponencial): maratona do mesmo canal
  // bate no limite rápido, assistir espaçado quase nunca bate.
  // Limite: 5 pontos — o 6º vídeo seguido do mesmo canal some
  // da grade, é pulado nos Shorts e redireciona no /watch.
  // ===========================================================
  const LIMITE_PONTOS_CANAL = 5;
  const MEIA_VIDA_COTA_MS = 12 * 60 * 60 * 1000;
  // bateu a cota, o canal some por 24h inteiras: resfriamento curto
  // só ensina a pessoa a esperar a noite pra voltar ao mesmo canal
  const BLOQUEIO_COTA_MS = 24 * 60 * 60 * 1000;
  const ultimoRegistroPorVideo = new Map();

  function chaveCanal(nome) {
    return prepararTermoCanal(nome || "").slug;
  }
  function lerHistoricoCota() {
    const bruto = GM_getValue(STORAGE_KEY_COTA_CANAL, {});
    return bruto && typeof bruto === "object" ? bruto : {};
  }
  function pontosDoCanal(nome) {
    const chave = chaveCanal(nome);
    if (!chave) return 0;
    const agora = Date.now();
    const registros = lerHistoricoCota()[chave] || [];
    return registros.reduce((soma, quando) =>
      soma + Math.pow(0.5, (agora - quando) / MEIA_VIDA_COTA_MS), 0);
  }
  // REGRA GLOBAL DE CANAL: lista manual OU cota. Toda superfície
  // (grade, Shorts, vídeo, página do canal, banner) chama ESTA
  // função, pra nenhuma ficar pra trás quando uma regra nova entra.
  function canalBloqueado(nomes) {
    return nomeDoCanalBateComBloqueados(nomes) || canalExcedeuCota(nomes);
  }
  function canalExcedeuCota(nomes) {
    const bloqueios = GM_getValue(STORAGE_KEY_COTA_BLOQUEIO, {}) || {};
    return (nomes || []).some((nome) => {
      if ((bloqueios[chaveCanal(nome)] || 0) > Date.now()) return true;
      if (pontosDoCanal(nome) >= LIMITE_PONTOS_CANAL - 0.5) return true;
      // handle e nome de exibição divergem (@NagutoRPG x Naguto):
      // slug contido no outro, com tamanho mínimo, conta como o mesmo
      const slug = chaveCanal(nome);
      if (slug.length < 4) return false;
      return Object.keys(bloqueios).some((chave) =>
        bloqueios[chave] > Date.now() && chave.length >= 4 &&
        (chave.includes(slug) || slug.includes(chave)));
    });
  }
  // Card de Shorts na prateleira não traz o canal — só título. Guarda
  // os títulos vistos de canais em cota pra limpar esses cards da
  // tela inicial também, sem precisar clicar pra descobrir.
  function tituloDeCanalEmCota(titulo) {
    if (!titulo) return false;
    const vistos = GM_getValue(STORAGE_KEY_COTA_TITULOS, {}) || {};
    const chave = normalizarTexto(titulo).slice(0, 80);
    const registro = vistos[chave];
    return !!(registro && registro.ate > Date.now());
  }
  function registrarVisualizacaoCanal(nome, idVideo, titulo) {
    const chave = chaveCanal(nome);
    if (!chave || !idVideo) return;
    // conta ao abrir (poucos segundos já treinam o algoritmo e já
    // assustam); só evita contar o mesmo vídeo de novo em 30s, que
    // é o run() repetindo na mesma página
    if (Date.now() - (ultimoRegistroPorVideo.get(idVideo) || 0) < 30000) return;
    ultimoRegistroPorVideo.set(idVideo, Date.now());
    const historico = lerHistoricoCota();
    const corte = Date.now() - 48 * 60 * 60 * 1000;
    historico[chave] = (historico[chave] || []).filter((q) => q > corte);
    historico[chave].push(Date.now());
    // não deixa o histórico crescer sem fim
    Object.keys(historico).forEach((k) => {
      historico[k] = historico[k].filter((q) => q > corte);
      if (!historico[k].length) delete historico[k];
    });
    GM_setValue(STORAGE_KEY_COTA_CANAL, historico);
    if (titulo) {
      const vistos = GM_getValue(STORAGE_KEY_COTA_TITULOS, {}) || {};
      vistos[normalizarTexto(titulo).slice(0, 80)] = { canal: chave, ate: Date.now() + BLOQUEIO_COTA_MS };
      Object.keys(vistos).forEach((k) => { if (vistos[k].ate <= Date.now()) delete vistos[k]; });
      GM_setValue(STORAGE_KEY_COTA_TITULOS, vistos);
    }
    if (pontosDoCanal(nome) >= LIMITE_PONTOS_CANAL - 0.5) {
      const bloqueios = GM_getValue(STORAGE_KEY_COTA_BLOQUEIO, {}) || {};
      bloqueios[chave] = Date.now() + BLOQUEIO_COTA_MS;
      GM_setValue(STORAGE_KEY_COTA_BLOQUEIO, bloqueios);
    }
    if (MODO_DIAGNOSTICO) {
      console.debug("[Filtro][Cota] " + nome + ": " + pontosDoCanal(nome).toFixed(2) + "/" + LIMITE_PONTOS_CANAL + " pontos");
    }
  }

  // ===========================================================
  // BLOQUEIO DE PÁGINA (canal bloqueado / vídeo pontuado no /watch)
  // ===========================================================

  let paginaJaBloqueada = false;
  let ultimoWatchAvaliado = null;

  // Vídeo longo pelo elemento, não pelo endereço: componentes em
  // inglês da página do vídeo (capturas: ytm-slim-video-metadata-
  // section-renderer, yt-compactify-video-action-bar-view-model,
  // yt-video-metadata-view-model). URL /watch é só reserva.
  function emContextoVideoLongo() {
    if (emContextoShorts()) return false;
    const meta = document.querySelector(
      "ytm-slim-video-metadata-section-renderer, yt-video-metadata-view-model, yt-compactify-video-action-bar-view-model"
    );
    if (meta) {
      const r = meta.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return true;
    }
    return window.location.pathname === "/watch";
  }
  function checarBloqueioDePagina() {
    const path = window.location.pathname;

    // Caso 1: está na página do canal (/@handle ou /channel/ID)
    const handleURL = extrairHandleDaURL(path);
    if (handleURL) {
      const nomesEncontrados = [handleURL];
      const tituloCanal = document.querySelector('h1, [class*="channel-name"], [class*="ChannelName"], #channel-header-container');
      if (tituloCanal && tituloCanal.textContent.trim()) nomesEncontrados.push(tituloCanal.textContent.trim());
      if (canalBloqueado(nomesEncontrados)) {
        if (!paginaJaBloqueada) {
          paginaJaBloqueada = true;
          window.location.replace(window.location.hostname.startsWith("m.") ? "https://m.youtube.com/" : "https://www.youtube.com/");
        }
        return;
      }
    }

    // Caso 2: assistindo um vídeo (/watch) — canal bloqueado manualmente
    // OU pontuação heurística acima do limite
    if (emContextoVideoLongo()) {
      const canalDoVideo = getCurrentChannelFromWatchPage();
      if (temSeloIA(document.body) || (canalDoVideo && (canalBloqueado([canalDoVideo])))) {
        if (!paginaJaBloqueada) {
          paginaJaBloqueada = true;
          window.location.replace(window.location.hostname.startsWith("m.") ? "https://m.youtube.com/" : "https://www.youtube.com/");
        }
        return;
      }

      const idAtual = window.location.href;
      if (canalDoVideo) registrarVisualizacaoCanal(canalDoVideo, idAtual);
      if (idAtual !== ultimoWatchAvaliado) {
        const titulo = getCurrentVideoTitleFromWatchPage();
        if (titulo && canalDoVideo) {
          ultimoWatchAvaliado = idAtual;
          const resultado = bateListaManual(titulo)
            ? { bloquear: true, pontuacao: 99, motivos: ["lista manual de títulos"] }
            : FiltroHeuristico.analisarVideo({ titulo, canal: canalDoVideo || "" });
          if (MODO_DIAGNOSTICO) console.debug("[Filtro][Watch] pontuacao " + resultado.pontuacao + ":", titulo, "| motivos:", resultado.motivos);
          if (resultado.bloquear) {
            paginaJaBloqueada = true;
            window.location.replace(window.location.hostname.startsWith("m.") ? "https://m.youtube.com/" : "https://www.youtube.com/");
            return;
          }
        }
      }
    }

    paginaJaBloqueada = false;
  }

  // ===========================================================
  // SHORTS
  // ===========================================================

  function tentarPularShortBloqueado() {
    // corta som/imagem do short bloqueado na hora, mesmo que a troca demore
    document.querySelectorAll("video").forEach((v) => { try { v.pause(); v.muted = true; } catch (e) {} });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true }));
    const botaoProximo = document.querySelector(
      '[aria-label*="Next" i], [aria-label*="Próximo" i], [aria-label*="próxima" i], .navigation-button.next-button, #navigation-button-down, [class*="next-button"]'
    );
    if (botaoProximo) { botaoProximo.click(); return; }
    const containerShorts = document.querySelector('#shorts-container, ytd-shorts, ytm-shorts-player-page-renderer, [class*="shorts-player"], [class*="reel-video-in-sequence"]');
    if (containerShorts) containerShorts.scrollBy({ top: window.innerHeight, behavior: "auto" });
    else window.scrollBy({ top: window.innerHeight, behavior: "auto" });
  }

  function encontrarShortAtivo() {
    const candidatos = document.querySelectorAll(
      '[class*="reel-video-in-sequence" i], ytm-shorts-player-page-renderer, [class*="shorts-player-page" i], [class*="reel-item-renderer" i], [class*="shorts-video-renderer" i]'
    );
    let melhor = null;
    let menorDistancia = Infinity;
    candidatos.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.height < 100) return;
      const distancia = Math.abs(rect.top);
      if (distancia < menorDistancia) { menorDistancia = distancia; melhor = el; }
    });
    return melhor || document.body;
  }

  let ultimoShortVerificado = null;
  const shortsVistosNaSessao = new Set();
  const shortsBloqueadosConhecidos = new Set();
  let puloDeShortEmAndamento = 0; // timestamp do último pulo disparado
  let tentativasPuloShort = 0;
  let pulosSeguidosMesmoCanal = 0;
  let ultimoCanalPulado = "";

  function mostrarLimiteShorts() {
    if (document.getElementById("yt-blocker-limite-shorts")) return;
    document.querySelectorAll("video").forEach((v) => { try { v.pause(); } catch (e) {} });
    const tela = document.createElement("div");
    tela.id = "yt-blocker-limite-shorts";
    tela.style.cssText = "position:fixed;inset:0;z-index:9999998;background:rgba(0,0,0,0.92);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font-family:sans-serif;text-align:center;padding:24px;";
    const texto = document.createElement("div");
    texto.textContent = "Você já viu " + LIMITE_SHORTS_SESSAO + " Shorts nesta sessão. Faça uma pausa — saia dos Shorts e volte depois se quiser continuar.";
    texto.style.cssText = "font-size:18px;line-height:1.5;max-width:320px;";
    const botao = document.createElement("button");
    botao.textContent = "Voltar ao início";
    botao.style.cssText = "font-size:16px;padding:12px 28px;border:none;border-radius:24px;background:#fff;color:#000;cursor:pointer;";
    botao.addEventListener("click", () => {
      window.location.href = window.location.hostname.startsWith("m.") ? "https://m.youtube.com/" : "https://www.youtube.com/";
    });
    tela.appendChild(texto);
    tela.appendChild(botao);
    document.documentElement.appendChild(tela);
    // quem não sabe voltar sozinho não fica preso na tela de pausa:
    // 2 segundos e volta pra tela inicial automaticamente
    setTimeout(() => {
      window.location.href = window.location.hostname.startsWith("m.") ? "https://m.youtube.com/" : "https://www.youtube.com/";
    }, 2000);
  }

  // Shorts também moram dentro do canal: /@canal/shorts e
  // /channel/ID/shorts. Sem isso, circular pelos Shorts de um
  // canal específico escapava de cota, bloqueio e limite.
  function emContextoShorts() {
    // primeiro o Short em si, pelos componentes em inglês do player
    // (capturas: shorts-page, yt-reel-channel-bar-view-model,
    // reel-action-bar-view-model) — vale em qualquer endereço,
    // inclusive dentro do canal; a URL é só reserva
    const player = document.querySelector(
      "shorts-page, yt-reel-channel-bar-view-model, reel-action-bar-view-model"
    );
    if (player) {
      const r = player.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) return true;
    }
    return /^\/shorts\//.test(window.location.pathname) ||
      /^\/@[^/]+\/shorts\/?$/.test(window.location.pathname) ||
      /^\/channel\/[^/]+\/shorts\/?$/.test(window.location.pathname);
  }
  function checarShortAtual() {
    if (!emContextoShorts()) {
      // saiu dos Shorts: a próxima entrada começa uma sessão nova
      if (shortsVistosNaSessao.size) shortsVistosNaSessao.clear();
      const tela = document.getElementById("yt-blocker-limite-shorts");
      if (tela) tela.remove();
      ultimoShortVerificado = null;
      return;
    }
    if (!processedKeywordSets.length && !blockedChannelNamesPreparados.length) {
      // mesmo sem listas manuais, o heurístico continua rodando
    }

    const escopo = encontrarShortAtivo();

    // no Shorts atual o título do vídeo ativo está no h1 da página
    // título do Short pelo componente dele; h1 dentro do canal é o
    // nome do canal (constante) e fazia todos os Shorts parecerem um só
    const tituloEl = escopo.querySelector('[class*="ShortsTitle"], [class*="shorts-title" i], h2[class*="title" i], .ytp-title-link, [class*="video-title" i]') ||
      document.querySelector("h1");
    const titulo = (tituloEl && tituloEl.textContent ? tituloEl.textContent : "").trim();
    const hashtagsAtuais = extractHashtags(escopo);
    const videoAtual = document.querySelector("video");
    const idAtual = window.location.pathname.startsWith("/shorts/")
      ? window.location.pathname
      : window.location.pathname + "|" + titulo + "|" +
        (videoAtual ? Math.round(videoAtual.duration || 0) : 0) + "|" +
        (videoAtual && videoAtual.currentSrc ? videoAtual.currentSrc.slice(-24) : "");
    const canalDaTela = canalAtualDaPagina();
    let canais = canalDaTela ? [canalDaTela] : extractChannelNames(escopo);

    let bloqueado = false;

    // 0) selo de IA do YouTube no Short
    if (temSeloIA(document.body)) bloqueado = true;

    // 1) bloqueio manual por palavra-chave no título
    if (!bloqueado && bateListaManual(titulo + " " + hashtagsAtuais)) bloqueado = true;

    // 2) bloqueio manual por canal (corrigido) + cota por canal
    if (!bloqueado && canais.length) bloqueado = canalBloqueado(canais);

    // 3) camada heurística por pontuação
    let resultadoHeuristico = null;
    if (!bloqueado) {
      resultadoHeuristico = FiltroHeuristico.analisarVideo({ titulo, canal: canais[0] || "", hashtags: hashtagsAtuais });
      if (resultadoHeuristico.bloquear) bloqueado = true;
    }

    if (MODO_DIAGNOSTICO && (resultadoHeuristico && resultadoHeuristico.pontuacao > 0)) {
      console.debug("[Filtro][Short] pontuacao " + resultadoHeuristico.pontuacao + ":", titulo, "| canais:", canais, "| motivos:", resultadoHeuristico.motivos);
    }

    if (bloqueado) shortsBloqueadosConhecidos.add(idAtual);

    // limite da sessão: conta só Short que a pessoa realmente viu
    // (bloqueado não conta), e só uma vez por Short
    // o canal aparece ~400ms DEPOIS da troca de Short (monitoramento
    // 2026-12-28): só marca como visto quando o canal já é conhecido,
    // senão o Short entra na sessão sem registrar cota e nunca mais conta
    if (!bloqueado && canais.length && !shortsVistosNaSessao.has(idAtual)) {
      shortsVistosNaSessao.add(idAtual);
      registrarVisualizacaoCanal(canais[0], idAtual, titulo);
      if (shortsVistosNaSessao.size > LIMITE_SHORTS_SESSAO) {
        mostrarLimiteShorts();
        return;
      }
    }
    if (shortsVistosNaSessao.size > LIMITE_SHORTS_SESSAO) { mostrarLimiteShorts(); return; }

    if (bloqueado && idAtual !== ultimoShortVerificado) {
      ultimoShortVerificado = idAtual;
      tentativasPuloShort = 0;
    }
    if (!bloqueado) { pulosSeguidosMesmoCanal = 0; ultimoCanalPulado = ""; }
    if (bloqueado) {
      // dentro da aba de Shorts do canal, o próximo é sempre do mesmo
      // canal bloqueado: pular vira loop infinito. Dois pulos seguidos
      // do mesmo canal = sai pra tela inicial
      const canalAtual = canais[0] || "";
      if (canalAtual && canalAtual === ultimoCanalPulado) pulosSeguidosMesmoCanal++;
      else { ultimoCanalPulado = canalAtual; pulosSeguidosMesmoCanal = 1; }
      if (pulosSeguidosMesmoCanal >= 2) {
        pulosSeguidosMesmoCanal = 0; ultimoCanalPulado = "";
        window.location.href = window.location.origin + "/";
        return;
      }
      // Um pulo de cada vez: dispara, espera o YouTube trocar de Short e
      // só então avalia o próximo. Sem isso os pulos se acumulavam e a
      // rolagem passava um monte de uma vez (cascata).
      const agora = Date.now();
      if (agora - puloDeShortEmAndamento < 1500) return;
      if (tentativasPuloShort >= 3) return;
      tentativasPuloShort++;
      puloDeShortEmAndamento = agora;
      tentarPularShortBloqueado();
    }
  }

  // ===========================================================
  // BLOQUEIO DE CARDS NA LISTA/GRADE/BUSCA
  // ===========================================================

  // A célula da grade nem sempre é o card: no YouTube atual o card vem
  // dentro de um div que é a célula. Esconder só o card deixa a célula
  // vazia ocupando o lugar (o buraco). Sobe até o ancestral que tem
  // praticamente o mesmo tamanho do card e esconde ele.
  function celulaDoCard(card) {
    let celula = card;
    const r0 = card.getBoundingClientRect();
    if (!r0.width || !r0.height) return celula;
    for (let nivel = 0; nivel < 4; nivel++) {
      const pai = celula.parentElement;
      if (!pai || pai === document.body || pai === document.documentElement) break;
      const rp = pai.getBoundingClientRect();
      const mesmoTamanho = Math.abs(rp.width - r0.width) <= 32 && Math.abs(rp.height - r0.height) <= 32;
      if (!mesmoTamanho) break;
      celula = pai;
    }
    return celula;
  }

  // assinatura do conteúdo que o nó mostra agora; se o YouTube reciclar o
  // nó para outro vídeo, a assinatura muda e o card é reavaliado
  const assinaturaDoCard = new WeakMap();
  function assinaturaAtual(card, titulo) {
    const link = card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    return (link ? link.getAttribute("href") : "") + "|" + titulo;
  }

  function blockContent(force = false) {
    if (force) {
      document.querySelectorAll(".yt-blocker-remove, .yt-blocker-invisible").forEach((el) => el.classList.remove("yt-blocker-remove", "yt-blocker-invisible"));
    }

    // só a unidade de fora: pai e filho casando ao mesmo tempo contava
    // dobrado e escondia pedaço dentro da célula
    const cards = Array.from(document.querySelectorAll(CARD_SELECTOR))
      .filter((card) => !(card.parentElement && card.parentElement.closest(CARD_SELECTOR)));
    const celulasOcultas = [];

    cards.forEach((card) => {
      const title = findVideoTitle(card).toLowerCase();
      const assinatura = assinaturaAtual(card, title);
      const jaOculto = card.classList.contains("yt-blocker-remove") ||
        card.classList.contains("yt-blocker-invisible") ||
        (card.parentElement && card.parentElement.classList.contains("yt-blocker-remove"));
      if (jaOculto && assinaturaDoCard.get(card) === assinatura) return;
      if (jaOculto) {
        // nó reciclado com outro vídeo: mostra de volta e reavalia
        card.classList.remove("yt-blocker-remove", "yt-blocker-invisible");
        if (card.parentElement) card.parentElement.classList.remove("yt-blocker-remove", "yt-blocker-invisible");
      }
      assinaturaDoCard.set(card, assinatura);

      const hashtags = extractHashtags(card).toLowerCase();
      const searchText = (title + " " + hashtags).trim();
      let shouldBlock = false;

      // 1) bloqueio manual por palavra-chave
      if (searchText && bateListaManual(searchText)) { shouldBlock = true; if (MODO_DIAGNOSTICO) console.debug("[Filtro][Card] lista manual:", findVideoTitle(card)); }

      // 2) bloqueio manual por canal (compara nome de exibição E handle)
      if (!shouldBlock) {
        const chs = extractChannelNames(card);
        if (chs.length && canalBloqueado(chs)) {
          shouldBlock = true;
        } else if (!chs.length && blockedChannelNamesPreparados.length) {
          const textoCard = (card.textContent || "").toLowerCase();
          shouldBlock = blockedChannelNamesPreparados.some((b) => b.normal && textoCard.includes(b.normal));
        }
      }

      // título já visto de canal que bateu a cota (card de Shorts
      // não mostra o canal, então o título é a identidade)
      if (!shouldBlock && tituloDeCanalEmCota(title)) shouldBlock = true;

      // selo de IA do YouTube no card
      if (!shouldBlock && temSeloIA(card)) shouldBlock = true;

      // 3) camada heurística por pontuação
      let resultadoHeuristico = null;
      if (!shouldBlock) {
        resultadoHeuristico = avaliarCardHeuristico(card);
        if (resultadoHeuristico.bloquear) shouldBlock = true;
      }

      if (MODO_DIAGNOSTICO && resultadoHeuristico && resultadoHeuristico.bloquear) {
        console.debug("[Filtro][Card] pontuacao " + resultadoHeuristico.pontuacao + ":", findVideoTitle(card), "| motivos:", resultadoHeuristico.motivos);
      }

      if (shouldBlock) {
        // esconde a célula inteira: a grade reagrupa e fecha o buraco
        const celula = celulaDoCard(card);
        celula.removeAttribute("is-in-first-column");
        celula.classList.remove("hide-grid-cell");
        celula.classList.add(hideOnlyMode ? "yt-blocker-invisible" : "yt-blocker-remove");
        if (celula !== card) card.classList.add(hideOnlyMode ? "yt-blocker-invisible" : "yt-blocker-remove");
        celulasOcultas.push(celula);
      }
    });
    reagrupar(celulasOcultas);
    reagruparPrateleiraGrade();
    esconderBannerDeCanalBloqueado();
    document.querySelectorAll('like-button-view-model button[aria-pressed="true"]')
      .forEach((botao) => reverterLikeSeAcendeu(botao));
  }

  // Prateleira de Shorts da busca/início é feita de FILEIRAS
  // (grid-shelf-view-model > .ytGridShelfViewModelGridShelfRow >
  // .ytGridShelfViewModelGridShelfItem): esconder um item deixa a fileira
  // com um só e um vão do lado. Redistribui os visíveis enchendo as
  // fileiras de cima e esconde as fileiras que sobrarem vazias.
  function reagruparPrateleiraGrade() {
    if (hideOnlyMode) return;
    const prateleiras = Array.from(document.querySelectorAll("grid-shelf-view-model"));
    const tratadas = new Set();
    prateleiras.forEach((primeira) => {
      if (tratadas.has(primeira)) return;
      // grupo de prateleiras vizinhas: irmãs consecutivas, sem vídeo
      // longo nem outro bloco entre elas
      const grupo = [primeira];
      let irma = primeira.nextElementSibling;
      while (irma) {
        if (irma.tagName.toLowerCase() === "grid-shelf-view-model") {
          grupo.push(irma);
        } else if (!irma.classList.contains("yt-blocker-remove") &&
                   irma.getBoundingClientRect().height > 0) {
          break; // bloco visível no meio (vídeo longo): não atravessa
        }
        // elemento invisível/bloqueado entre prateleiras não quebra o
        // grupo: na tela elas estão coladas, então reagrupa através dele
        irma = irma.nextElementSibling;
      }
      grupo.forEach((prat) => tratadas.add(prat));

      // uma prateleira pode ter VÁRIAS fileiras (início e busca têm 2):
      // pega todas, senão a segunda fileira fica de fora do reagrupamento
      const fileiras = grupo.flatMap((prat) =>
        Array.from(prat.querySelectorAll(".ytGridShelfViewModelGridShelfRow")));
      if (!fileiras.length) return;
      const itens = [];
      let capacidade = 2;
      fileiras.forEach((fileira) => {
        const daFileira = Array.from(fileira.querySelectorAll(".ytGridShelfViewModelGridShelfItem"));
        capacidade = Math.max(capacidade, daFileira.filter((item) =>
          !item.classList.contains("yt-blocker-remove")).length);
        daFileira.forEach((item) => itens.push(item));
      });
      const visiveis = itens.filter((item) => !item.classList.contains("yt-blocker-remove") &&
        !item.querySelector(".yt-blocker-remove"));
      const ocultos = itens.filter((item) => !visiveis.includes(item));
      if (!visiveis.length) {
        grupo.forEach((prat) => prat.classList.add("yt-blocker-remove"));
        return;
      }
      if (ocultos.length) {
        fileiras.forEach((fileira, i) => {
          visiveis.slice(i * capacidade, (i + 1) * capacidade)
            .forEach((item) => { try { fileira.appendChild(item); } catch (e) {} });
        });
        const ultima = fileiras[fileiras.length - 1];
        ocultos.forEach((item) => { try { ultima.appendChild(item); } catch (e) {} });
      }
      // prateleira que sobrou vazia some; fileira com um item só
      // (isolado, sem vizinho pra agrupar) centraliza o item
      const itemVisivel = (item) => !item.classList.contains("yt-blocker-remove") &&
        !item.querySelector(".yt-blocker-remove");
      grupo.forEach((prat) => {
        const visiveisNaPrat = Array.from(prat.querySelectorAll(".ytGridShelfViewModelGridShelfItem"))
          .filter(itemVisivel);
        prat.classList.toggle("yt-blocker-remove", visiveisNaPrat.length === 0);
      });
      fileiras.forEach((fileira) => {
        const visiveisAqui = Array.from(fileira.querySelectorAll(".ytGridShelfViewModelGridShelfItem"))
          .filter(itemVisivel);
        const isolado = visiveisAqui.length === 1;
        fileira.style.justifyContent = isolado ? "center" : "";
        visiveisAqui.forEach((item) => {
          item.style.marginLeft = isolado ? "auto" : "";
          item.style.marginRight = isolado ? "auto" : "";
        });
      });
    });
  }

  // Na busca, o canal bloqueado ainda aparece como banner no topo (com
  // botão Inscreva-se), mesmo com a página do canal já bloqueada. Se o
  // nome do botão bate com a lista, some com o banner inteiro.
  function esconderBannerDeCanalBloqueado() {
    document.querySelectorAll('yt-subscribe-button-view-model button, [aria-label^="Inscreva-se em "], [aria-label^="Subscribe to "]')
      .forEach((botao) => {
        const rotulo = botao.getAttribute("aria-label") || "";
        const nome = rotulo.replace(/^(Inscreva-se em|Subscribe to)\s+/i, "").replace(/\.$/, "").trim();
        if (!nome || !canalBloqueado([nome])) return;
        // sobe até o bloco do banner: largura cheia, altura de banner,
        // contendo o link/avatar do canal
        let bloco = null;
        let no = botao.parentElement;
        for (let nivel = 0; no && nivel < 14; nivel++) {
          const r = no.getBoundingClientRect();
          if (r.height > 420) break;
          // bloco do banner: largura cheia, altura de banner, com avatar/
          // link do canal e SEM card de vídeo dentro (não engole a busca)
          if (r.width >= 300 && r.height > 0 &&
              no.querySelector('a[href*="/@"], yt-avatar-shape, avatar-view-model') &&
              !no.querySelector(CARD_SELECTOR)) {
            bloco = no;
          }
          no = no.parentElement;
        }
        if (bloco) bloco.classList.add("yt-blocker-remove");
      });
  }

  // Esconder nem sempre reagrupa: tem prateleira em que a célula oculta
  // continua ocupando o lugar (grade com posição fixa, coluna com altura
  // reservada) e sobra célula cortada/vazia do lado. Mover as ocultas pro
  // fim faz os visíveis ocuparem os primeiros lugares; em prateleira de
  // colunas (Shorts 2x2), redistribui os visíveis entre as colunas pra
  // não sobrar uma coluna vazia ao lado de outra cheia.
  function reagrupar(celulasOcultas) {
    if (!celulasOcultas.length || hideOnlyMode) return;
    const porPai = new Map();
    celulasOcultas.forEach((celula) => {
      // prateleira de grade tem reagrupamento próprio (por fileiras)
      if (celula.closest && celula.closest("grid-shelf-view-model")) return;
      const pai = celula.parentElement;
      if (!pai) return;
      if (!porPai.has(pai)) porPai.set(pai, []);
      porPai.get(pai).push(celula);
    });
    // prateleiras em colunas: pais irmãos, cada um com cards dentro
    const porAvo = new Map();
    porPai.forEach((ocultas, pai) => {
      const avo = pai.parentElement;
      if (!avo) return;
      if (!porAvo.has(avo)) porAvo.set(avo, new Set());
      porAvo.get(avo).add(pai);
    });
    const paisTratados = new Set();
    porAvo.forEach((pais, avo) => {
      const colunas = Array.from(avo.children).filter((filho) =>
        filho.querySelector && filho.querySelector(CARD_SELECTOR));
      if (colunas.length < 2 || colunas.length > 4) return;
      const unidades = [];
      colunas.forEach((coluna) => {
        Array.from(coluna.querySelectorAll(CARD_SELECTOR))
          .filter((card) => !(card.parentElement && card.parentElement.closest(CARD_SELECTOR)))
          .forEach((card) => {
            const celula = celulaDoCard(card);
            if (celula !== coluna && !celula.contains(coluna) && !unidades.includes(celula)) unidades.push(celula);
          });
      });
      if (unidades.length < 3 || unidades.length > 12) return;
      const visiveis = unidades.filter((u) => !u.classList.contains("yt-blocker-remove"));
      const ocultas = unidades.filter((u) => u.classList.contains("yt-blocker-remove"));
      if (!ocultas.length || !visiveis.length) return;
      const porColuna = Math.ceil(visiveis.length / colunas.length);
      colunas.forEach((coluna, i) => {
        visiveis.slice(i * porColuna, (i + 1) * porColuna)
          .forEach((u) => { try { coluna.appendChild(u); } catch (e) {} });
        paisTratados.add(coluna);
      });
      ocultas.forEach((u) => { try { colunas[colunas.length - 1].appendChild(u); } catch (e) {} });
    });
    // resto: ocultas pro fim do próprio pai
    porPai.forEach((ocultas, pai) => {
      if (paisTratados.has(pai)) return;
      ocultas.forEach((celula) => { try { pai.appendChild(celula); } catch (e) {} });
    });
  }

  function showCustomConfirm(message, callback) {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.7);z-index:99999;display:flex;align-items:center;justify-content:center;";
    overlay.innerHTML = safeHTML(`
        <div style="background:#282828;color:#fff;border-radius:12px;padding:24px;max-width:460px;text-align:center;">
            <p style="font-size:16px;margin:0 0 20px;white-space:pre-wrap;">${message}</p>
            <div style="display:flex;justify-content:center;gap:12px;">
                ${callback ? '<button id="cancel" style="padding:10px 24px;border:none;border-radius:20px;background:#383838;color:#fff;cursor:pointer;">Cancelar</button>' : ""}
                <button id="ok" style="padding:10px 24px;border:none;border-radius:20px;background:#3ea6ff;color:#000;font-weight:600;cursor:pointer;">OK</button>
            </div>
        </div>
    `);
    document.body.appendChild(overlay);
    const cancelBtn = overlay.querySelector("#cancel");
    if (cancelBtn) cancelBtn.onclick = () => overlay.remove();
    overlay.querySelector("#ok").onclick = () => { overlay.remove(); if (callback) callback(); };
  }

  // ===========================================================
  // ATUALIZAÇÃO REMOTA VIA GITHUB
  // ===========================================================

  function buscarConteudoGitHub(url) {
    return new Promise((resolve, reject) => {
      if (!url || url.startsWith("COLE_AQUI")) { reject(new Error("URL nao configurada")); return; }
      // "cache: no-store" via parâmetro na URL evita pegar versão
      // antiga em cache do CDN do GitHub
      const urlSemCache = url + (url.includes("?") ? "&" : "?") + "t=" + Date.now();
      GM_xmlhttpRequest({
        method: "GET",
        url: urlSemCache,
        timeout: 15000,
        onload: (resp) => {
          try {
            if (resp.status < 200 || resp.status >= 300) { reject(new Error("HTTP " + resp.status)); return; }
            const linhas = (resp.responseText || "")
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean);
            resolve(linhas);
          } catch (e) { reject(e); }
        },
        onerror: reject,
        ontimeout: () => reject(new Error("timeout")),
      });
    });
  }

  // Junta o que já existia localmente (inclusive o que foi bloqueado
  // direto no celular, pelo menu de "Bloquear este canal/vídeo") com
  // o que veio do GitHub, sem duplicar. Assim editar o GitHub nunca
  // apaga um bloqueio que você fez direto no aparelho.
  function mesclarListas(local, remoto) {
    const vistos = new Set(local.map((x) => x.toLowerCase()));
    const resultado = [...local];
    for (const item of remoto) {
      if (!vistos.has(item.toLowerCase())) {
        vistos.add(item.toLowerCase());
        resultado.push(item);
      }
    }
    return resultado;
  }

  async function atualizarDoGitHub(manual) {
    if (!GITHUB_ATIVO) {
      if (manual) showCustomConfirm("Atualização via GitHub ainda não configurada. Preencha GITHUB_URL_TITULOS e GITHUB_URL_CANAIS no início do script.");
      return;
    }
    try {
      const [titulosRemoto, canaisRemoto] = await Promise.all([
        buscarConteudoGitHub(GITHUB_URL_TITULOS),
        buscarConteudoGitHub(GITHUB_URL_CANAIS)
      ]);

      const titulosLocal = GM_getValue(STORAGE_KEY_TITLES, []);
      const canaisLocal = GM_getValue(STORAGE_KEY_CHANNELS, []);

      GM_setValue(STORAGE_KEY_TITLES, mesclarListas(titulosLocal, titulosRemoto));
      GM_setValue(STORAGE_KEY_CHANNELS, mesclarListas(canaisLocal, canaisRemoto));
      GM_setValue(STORAGE_KEY_ULTIMA_ATT_GITHUB, new Date().toISOString());

      loadTitleKeywords();
      loadChannelNames();
      blockContent(true);

      if (manual) showCustomConfirm("Filtros atualizados do GitHub com sucesso.");
      if (MODO_DIAGNOSTICO) console.debug("[Filtro][GitHub] atualizado:", { titulosRemoto, canaisRemoto });
    } catch (e) {
      if (manual) showCustomConfirm("Não consegui atualizar do GitHub: " + e.message);
      if (MODO_DIAGNOSTICO) console.debug("[Filtro][GitHub] erro:", e.message);
    }
  }

  // ===========================================================
  // INIT
  // ===========================================================

  loadTitleKeywords();
  loadChannelNames();
  hideOnlyMode = GM_getValue(STORAGE_KEY_HIDE_ONLY, false);

  GM_registerMenuCommand("Bloquear este canal", blockCurrentChannel);
  GM_registerMenuCommand("Bloquear este vídeo", blockCurrentVideo);
  GM_registerMenuCommand("Atualizar filtros agora (GitHub)", () => atualizarDoGitHub(true));

  if (GITHUB_ATIVO) {
    setTimeout(() => atualizarDoGitHub(false), 3000);
    setInterval(() => atualizarDoGitHub(false), GITHUB_ATUALIZAR_A_CADA_MS);
  }

  let revertendoLike = false;
  function bloquearBotoesInteracao(e) {
    if (revertendoLike) return;
    if (e.target.closest && e.target.closest("[data-yt-blocker-dislike]")) return;
    const alvo = e.target.closest(
      // Identificadores em inglês primeiro (componente/classe não mudam com
      // o idioma da conta); nome traduzido só como reserva, PT e EN.
      // As classes ytSpecButtonShapeNext* são só estilo (Filled/Text/…),
      // iguais em todos os botões — não identificam função.
      // componentes atuais (captura v1.4, 2026-12-27): o botão mora dentro
      // de yt-subscribe-button-view-model / like-button-view-model /
      // dislike-button-view-model — inglês, independente do idioma da conta
      'yt-subscribe-button-view-model, like-button-view-model, dislike-button-view-model, ' +
      'ytd-subscribe-button-renderer, ytm-subscribe-button-renderer, [class*="subscribe-button" i], [data-action*="subscribe" i], #like-button, [class*="like-button" i], [class*="dislike-button" i], ' +
      '[aria-label^="Inscreva-se" i], [aria-label^="Inscrever-se" i], [aria-label*="Subscribe" i], [aria-label*="Inscrever" i], [aria-label*="like this video" i], [aria-label*="Gostei" i], [aria-label*="dislike" i]'
    );
    if (alvo) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
  }

  document.addEventListener("click", bloquearBotoesInteracao, true);
  document.addEventListener("touchend", bloquearBotoesInteracao, true);
  document.addEventListener("pointerdown", bloquearBotoesInteracao, true);
  document.addEventListener("touchstart", bloquearBotoesInteracao, { capture: true, passive: false });

  // Toque duplo no Short dá like sem passar pelo botão. Barrar o segundo
  // toque quebrava o gesto (pausava, abria o menu de segurar, carregava):
  // em vez disso, se o like acender por qualquer caminho, desliga de volta.
  function reverterLikeSeAcendeu(botao) {
    if (!botao || botao.getAttribute("aria-pressed") !== "true") return;
    revertendoLike = true;
    try { botao.click(); } catch (e) {}
    setTimeout(() => { revertendoLike = false; }, 300);
  }
  new MutationObserver((mutacoes) => {
    mutacoes.forEach((m) => {
      if (m.target.closest && m.target.closest("like-button-view-model")) {
        reverterLikeSeAcendeu(m.target.closest("button") || m.target);
      }
    });
  }).observe(document.documentElement, {
    subtree: true, attributes: true, attributeFilter: ["aria-pressed"]
  });

  document.addEventListener("mousedown", captureRightClick, true);

  function esconderComentarios() {
    if (!BLOQUEAR_COMENTARIOS) return;
    // carrossel de comentários da página do vídeo
    document.querySelectorAll("yt-video-metadata-carousel-view-model").forEach((el) => {
      if ((el.textContent || "").indexOf("Comentários") >= 0) el.classList.add("yt-blocker-remove");
    });
    // botão de comentários dos Shorts ("Ver N comentários")
    document.querySelectorAll('[aria-label*="comentários" i], [aria-label*="comments" i]').forEach((el) => {
      el.classList.add("yt-blocker-remove");
    });
  }

  function clicarNaoTenhoInteresse(botaoNosso) {
    // 1) se existir um dislike de verdade escondido na página, usa ele
    const dislikeReal = document.querySelector("dislike-button-view-model button");
    if (dislikeReal && emContextoShorts() && dislikeReal.offsetParent !== null) {
      dislikeReal.click();
      return;
    }
    // 2) abre o menu ⋮ do Short e clica em "Não tenho interesse"/"Não gostei"
    const escopo = botaoNosso.closest("ytm-reel-player-overlay-renderer") || document;
    const menu = escopo.querySelector('[aria-label="Mais ações"], [aria-label="More actions"]') ||
      document.querySelector('[aria-label="Mais ações"], [aria-label="More actions"]');
    if (!menu) return;
    menu.click();
    let tentativas = 0;
    const procurar = setInterval(() => {
      tentativas++;
      const item = Array.from(document.querySelectorAll("button, [role='menuitem'], [role='button']"))
        .find((el) => /não tenho interesse|não gostei|not interested|dislike/i.test(el.textContent || "") &&
          el.getBoundingClientRect().height > 0 && !el.hasAttribute("data-yt-blocker-dislike"));
      if (item) {
        clearInterval(procurar);
        item.click();
        botaoNosso.style.opacity = "0.45";
      } else if (tentativas > 20) {
        clearInterval(procurar); // menu abriu sem a opção: deixa aberto pra pessoa ver
      }
    }, 100);
  }

  function injetarNaoGosteiShorts() {
    if (!MOSTRAR_NAO_GOSTEI_SHORTS || !emContextoShorts()) return;
    document.querySelectorAll("like-button-view-model").forEach((gostei) => {
      const pai = gostei.parentElement;
      if (!pai || pai.querySelector("[data-yt-blocker-dislike]")) return;
      const botao = document.createElement("button");
      botao.setAttribute("data-yt-blocker-dislike", "1");
      botao.setAttribute("aria-label", "Não gostei — não recomendar este conteúdo");
      botao.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:2px;" +
        "background:transparent;border:none;color:#fff;cursor:pointer;padding:2px 0;" +
        "font-family:sans-serif;font-size:12px;text-shadow:0 1px 3px rgba(0,0,0,0.8);";
      // reaproveita o próprio ícone do Gostei, virado de cabeça pra baixo
      const svgOriginal = gostei.querySelector("svg");
      if (svgOriginal) {
        const svg = svgOriginal.cloneNode(true);
        svg.removeAttribute("class");
        svg.style.cssText = "width:28px;height:28px;transform:rotate(180deg);fill:#fff;";
        botao.appendChild(svg);
      } else {
        const icone = document.createElement("span");
        icone.textContent = "👎";
        icone.style.fontSize = "24px";
        botao.appendChild(icone);
      }
      const rotulo = document.createElement("span");
      rotulo.textContent = "Não gostei";
      botao.appendChild(rotulo);
      botao.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        clicarNaoTenhoInteresse(botao);
      }, true);
      pai.insertBefore(botao, gostei.nextSibling);
    });
  }


  // ===========================================================
  // PULAR ANÚNCIO AUTOMATICAMENTE (base: Youtube-Adblock v5.2,
  // só a função de pular — sem a parte de tela preta/recuperação)
  // Vídeo longo: clica "Pular" quando libera; anúncio sem pulo
  // é silenciado e avançado pro fim. Shorts: anúncio patrocinado
  // é pulado pro próximo Short. Slots de anúncio somem da grade.
  // ===========================================================
  let ultimoPuloAnuncioShort = 0;
  let somEstavaLigadoAntesDoAnuncio = null;

  function pularAnuncio() {
    // slots/banners de anúncio fora da grade e da busca
    document.querySelectorAll(
      "ad-slot-renderer, ytd-ad-slot-renderer, ytm-companion-ad-renderer, #masthead-ad"
    ).forEach((el) => el.classList.add("yt-blocker-remove"));

    if (emContextoShorts()) {
      const rotuloAnuncio = Array.from(document.querySelectorAll("body *")).some((el) => {
        if (el.childElementCount > 0) return false;
        const texto = (el.textContent || "").trim();
        if (!/^(patrocinado|anúncio|sponsored)$/i.test(texto)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
      }) || !!document.querySelector(
        "ad-slot-renderer, ytm-companion-ad-renderer, [class*='reel-ad' i], [class*='shorts-ad' i]"
      );
      if (rotuloAnuncio && Date.now() - ultimoPuloAnuncioShort > 1500) {
        ultimoPuloAnuncioShort = Date.now();
        tentarPularShortBloqueado();
      }
      return;
    }

    const videoAnuncio = document.querySelector(".ad-showing video");
    const videoPrincipal = document.querySelector("video");
    if (!videoAnuncio) {
      if (somEstavaLigadoAntesDoAnuncio !== null && videoPrincipal) {
        videoPrincipal.muted = !somEstavaLigadoAntesDoAnuncio;
        somEstavaLigadoAntesDoAnuncio = null;
      }
      return;
    }
    if (somEstavaLigadoAntesDoAnuncio === null) {
      somEstavaLigadoAntesDoAnuncio = !videoAnuncio.muted;
    }
    const botaoPular = document.querySelector(
      ".ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, " +
      ".ytp-ad-skip-button-container button, .ytp-ad-skip-button-slot button"
    );
    if (botaoPular && botaoPular.offsetParent !== null && !botaoPular.disabled) {
      const r = botaoPular.getBoundingClientRect();
      if (r.width >= 1 && r.height >= 1) { botaoPular.click(); return; }
    }
    // anúncio sem botão de pular: silencia e avança pro fim dele
    videoAnuncio.muted = true;
    if (videoAnuncio.duration && isFinite(videoAnuncio.duration)) {
      const pertoDoFim = videoAnuncio.duration - 0.1;
      if (videoAnuncio.currentTime < pertoDoFim) videoAnuncio.currentTime = pertoDoFim;
    } else {
      videoAnuncio.playbackRate = 16;
    }
    if (videoAnuncio.paused) videoAnuncio.play().catch(() => {});
  }
  setInterval(pularAnuncio, 500);

  function run() {
    injectHeaderButton();
    esconderComentarios();
    injetarNaoGosteiShorts();
    checarBloqueioDePagina();
    checarShortAtual();
    blockContent();
  }
  run();
  // reage quando o YouTube monta/troca conteúdo, em vez de esperar o
  // próximo ciclo de 600ms com o card bloqueado piscando na tela
  let runAgendado = null;
  function agendarRun() {
    if (runAgendado) return;
    runAgendado = setTimeout(() => { runAgendado = null; run(); }, 60);
  }
  try {
    new MutationObserver((mutacoes) => {
      const relevante = mutacoes.some((m) =>
        Array.from(m.addedNodes).some((n) => n.nodeType === 1 &&
          n.id !== SECRET_ZONE_ID && n.id !== "yt-blocker-settings") ||
        Array.from(m.removedNodes).some((n) => n.nodeType === 1 && n.id === SECRET_ZONE_ID));
      if (relevante) agendarRun();
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { /* sem observer, o intervalo abaixo segura */ }
  document.addEventListener("yt-navigate-finish", agendarRun);
  window.addEventListener("popstate", agendarRun);
  setInterval(run, 1500); // reserva, bem mais leve que os 600ms de antes
})();
