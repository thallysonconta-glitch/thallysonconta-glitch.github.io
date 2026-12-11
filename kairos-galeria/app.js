// Kairós Studio — galeria web do cliente (pré-seleção e álbum final).
//
// Contrato de dados (escrito pelo app Android):
//   Firestore, coleção "galerias", documento ID = token do link (?g=TOKEN).
//   Campos: titulo, clienteNome, status ("PRESELECAO"|"FINAL"|"REVOGADO"),
//   expiraEm (millis, 0 = nunca), revogado (bool), midias (array),
//   favoritas (array de ids), selecaoEnviadaEm (millis), atualizadoEm.
//   Cada mídia: {id, tipo:"FOTO"|"VIDEO", nome, largura, altura, duracaoMs,
//   previaId, capaId, webId, originalId} — ids de arquivos no Google Drive
//   compartilhados como "qualquer pessoa com o link".
//   Na pré-seleção webId/originalId vêm vazios e NUNCA são carregados aqui.
//   Favoritar grava só {favoritas, selecaoEnviadaEm} via REST (PATCH
//   com updateMask), sem login e sem SDK — só apiKey + projectId.

import { firebaseConfig } from "./config.js";

// ---------- elementos ----------
const $ = (id) => document.getElementById(id);
const elTitulo = $("titulo");
const elSubtitulo = $("subtitulo");
const elInfoExtra = $("infoExtra");
const elStatusSelecao = $("statusSelecao");
const elCapaFundo = $("capaFundo");
const elEstado = $("estado");
const elSpinner = $("spinner");
const elEstadoTitulo = $("estadoTitulo");
const elEstadoTexto = $("estadoTexto");
const elEstadoBotao = $("estadoBotao");
const elGaleria = $("galeria");
const elRodape = $("rodape");
const elBarra = $("barraInferior");
const elBotaoPrincipal = $("botaoPrincipal");
const elToast = $("toast");
const elTelaCheia = $("telaCheia");
const elTcPalco = $("tcPalco");
const elTcContador = $("tcContador");
const elTcNome = $("tcNome");
const elTcAcao = $("tcAcao");
const elTcAnterior = $("tcAnterior");
const elTcProxima = $("tcProxima");
const elModalFundo = $("modalFundo");
const elModalTexto = $("modalTexto");

// ---------- estado ----------
let galeria = null; // documento do Firestore
let modo = null; // "PRESELECAO" | "FINAL"
let midias = [];
let favoritas = new Set();
let selecaoEnviadaEm = 0;
let selecaoAlterada = false;
let enviando = false;
let tokenGaleria = "";
let tiles = []; // elementos do mosaico, na ordem das mídias
let indiceAtual = -1; // mídia aberta na tela cheia
let elementoFocoAnterior = null;
let downloads = null; // {lista, indice, timer, iframes} durante "Baixar todas"

// ---------- ícones (SVG inline) ----------
const SVG_CORACAO =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="coracao" d="M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.3.9 4.4 2.4C13.1 5.9 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z"/></svg>';
const SVG_BAIXAR =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="baixar" d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5M4.5 19.5h15"/></svg>';
const SVG_PLAY =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';

// ---------- URLs do Google Drive ----------
const urlMiniatura = (id, largura) =>
  `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${largura}`;
const urlDownload = (id) =>
  `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
const urlEmbedVideo = (id) =>
  `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;

// Id da imagem de capa/miniatura da mídia, conforme o modo.
// Na pré-seleção só previaId/capaId — webId/originalId nem são lidos.
function idMiniatura(m) {
  if (modo === "PRESELECAO") return m.capaId || m.previaId || "";
  return m.capaId || m.webId || m.originalId || "";
}

// Id da foto grande na tela cheia (vídeo é tratado à parte, via embed).
function idFotoGrande(m) {
  if (modo === "PRESELECAO") return m.previaId || m.capaId || "";
  return m.webId || m.originalId || m.capaId || "";
}

function idDownload(m) {
  if (modo !== "FINAL") return "";
  return m.originalId || m.webId || "";
}

function proporcao(m) {
  const l = Number(m.largura) || 0;
  const a = Number(m.altura) || 0;
  if (l > 0 && a > 0) return Math.min(3.2, Math.max(0.4, l / a));
  return m.tipo === "VIDEO" ? 16 / 9 : 4 / 3;
}

function formatarDuracao(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (!total) return "";
  const h = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const seg = total % 60;
  const mm = h ? String(min).padStart(2, "0") : String(min);
  const ss = String(seg).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatarData(millis) {
  return new Date(millis).toLocaleDateString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
  });
}

function formatarDataHora(millis) {
  const d = new Date(millis);
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${formatarData(millis)} às ${hora}`;
}

// ---------- mensagens / estados ----------
let toastTimer = null;
function toast(mensagem, duracaoMs = 3600) {
  elToast.textContent = mensagem;
  elToast.hidden = false;
  clearTimeout(toastTimer);
  if (duracaoMs > 0) {
    toastTimer = setTimeout(() => { elToast.hidden = true; }, duracaoMs);
  }
}

function mostrarEstado(titulo, texto, opcoes = {}) {
  elEstadoTitulo.textContent = titulo;
  elEstadoTexto.textContent = texto;
  elSpinner.hidden = !opcoes.carregando;
  elEstadoBotao.hidden = !opcoes.tentarDeNovo;
  elEstado.hidden = false;
  elGaleria.hidden = true;
  elBarra.hidden = true;
  elRodape.hidden = true;
}

elEstadoBotao.addEventListener("click", () => carregar());


// ---------- Firestore via REST (sem login, sem SDK) ----------
// A galeria é pública por link: as regras permitem ler galerias/{token}
// válida e gravar só favoritas/selecaoEnviadaEm. A apiKey só identifica
// o projeto; não é segredo.
function urlDocumento(token) {
  return "https://firestore.googleapis.com/v1/projects/" +
    encodeURIComponent(firebaseConfig.projectId) +
    "/databases/(default)/documents/galerias/" + encodeURIComponent(token);
}
function decodificarValor(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return Date.parse(v.timestampValue) || 0;
  if ("arrayValue" in v)
    return (v.arrayValue.values || []).map(decodificarValor);
  if ("mapValue" in v) return decodificarCampos(v.mapValue.fields || {});
  return null;
}
function decodificarCampos(campos) {
  const saida = {};
  for (const [chave, valor] of Object.entries(campos || {}))
    saida[chave] = decodificarValor(valor);
  return saida;
}
async function lerGaleriaRest(token) {
  const resposta = await fetch(
    urlDocumento(token) + "?key=" + encodeURIComponent(firebaseConfig.apiKey));
  if (resposta.status === 404 || resposta.status === 403) return null; // inexistente, revogada ou expirada: regras negam a leitura
  if (!resposta.ok) throw new Error("Firestore respondeu " + resposta.status);
  const doc = await resposta.json();
  return decodificarCampos(doc.fields || {});
}
async function gravarSelecaoRest(idsFavoritas, agora) {
  const url = urlDocumento(tokenGaleria) +
    "?updateMask.fieldPaths=favoritas" +
    "&updateMask.fieldPaths=selecaoEnviadaEm" +
    "&key=" + encodeURIComponent(firebaseConfig.apiKey);
  const resposta = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: {
      favoritas: { arrayValue: { values:
        idsFavoritas.map((id) => ({ stringValue: id })) } },
      selecaoEnviadaEm: { integerValue: String(agora) },
    } }),
  });
  if (!resposta.ok) throw new Error("Firestore respondeu " + resposta.status);
}

// ---------- carregamento ----------
async function carregar() {
  mostrarEstado("Carregando sua galeria…", "Só um instante.", { carregando: true });
  elSubtitulo.textContent = "Carregando…";

  const token = (new URLSearchParams(location.search).get("g") || "").trim();
  if (!token || token.includes("/")) {
    elSubtitulo.textContent = "Link da galeria";
    mostrarEstado(
      "Link inválido",
      "Este endereço não traz o código da galeria. Confira se você abriu o link completo que o estúdio enviou."
    );
    return;
  }

  let dados;
  try {
    tokenGaleria = token;
    dados = await lerGaleriaRest(token);
    if (dados === null) {
      elSubtitulo.textContent = "Link da galeria";
      mostrarEstado(
        "Galeria não encontrada",
        "Não achamos nenhuma galeria neste link. Ele pode ter sido digitado incompleto, ter expirado ou ter sido desativado — peça o link novamente ao estúdio."
      );
      return;
    }
  } catch (erro) {
    console.error("Erro ao carregar a galeria:", erro);
    elSubtitulo.textContent = "Galeria do cliente";
    mostrarEstado(
      "Não conseguimos abrir a galeria",
      "Pode ser a conexão. Confira sua internet e tente de novo; se continuar, avise o estúdio.",
      { tentarDeNovo: true }
    );
    return;
  }

  galeria = dados;
  modo = dados.status;
  elTitulo.textContent = dados.titulo || "Sua galeria";
  document.title = `${dados.titulo || "Sua galeria"} — Kairós Studio`;

  if (dados.revogado === true || modo === "REVOGADO") {
    elSubtitulo.textContent = "Galeria do cliente";
    mostrarEstado(
      "Este link foi desativado",
      "O estúdio desativou o acesso a esta galeria. Se você ainda precisa das fotos, fale com o fotógrafo."
    );
    return;
  }
  if (modo !== "PRESELECAO" && modo !== "FINAL") {
    elSubtitulo.textContent = "Link da galeria";
    mostrarEstado(
      "Link inválido",
      "Esta galeria está em um estado que a página não reconhece. Peça o link novamente ao estúdio."
    );
    return;
  }
  if (Number(dados.expiraEm) > 0 && Date.now() > Number(dados.expiraEm)) {
    elSubtitulo.textContent = "Galeria do cliente";
    mostrarEstado(
      "Este link expirou",
      `O acesso a esta galeria terminou em ${formatarData(Number(dados.expiraEm))}. Fale com o estúdio se precisar de um novo link.`
    );
    return;
  }

  // Só mídia com arquivo visível neste modo vira tile (nada de quadro
  // quebrado por mídia ainda subindo ao Drive).
  midias = (Array.isArray(dados.midias) ? dados.midias : []).filter(
    (m) => m && typeof m === "object" && m.id &&
      (modo === "PRESELECAO"
        ? (m.previaId || m.capaId)
        : (m.webId || m.originalId || m.capaId))
  );
  const idsValidos = new Set(midias.map((m) => m.id));
  favoritas = new Set(
    (Array.isArray(dados.favoritas) ? dados.favoritas : []).filter((id) => idsValidos.has(id))
  );
  selecaoEnviadaEm = Number(dados.selecaoEnviadaEm) || 0;
  selecaoAlterada = false;

  montarCabecalho();

  if (!midias.length) {
    mostrarEstado(
      "Álbum vazio por enquanto",
      "Ainda não há fotos ou vídeos nesta galeria. Volte daqui a pouco ou fale com o estúdio."
    );
    return;
  }

  montarMosaico();
  elEstado.hidden = true;
  elGaleria.hidden = false;
  elRodape.hidden = false;
  elBarra.hidden = false;
  layoutMosaico();
  atualizarBarra();
  atualizarStatusSelecao();
}

function montarCabecalho() {
  const fotos = midias.filter((m) => m.tipo !== "VIDEO").length;
  const videos = midias.length - fotos;
  const contagem = [
    fotos ? `${fotos} ${fotos === 1 ? "foto" : "fotos"}` : "",
    videos ? `${videos} ${videos === 1 ? "vídeo" : "vídeos"}` : "",
  ].filter(Boolean).join(" e ");

  elSubtitulo.textContent =
    modo === "PRESELECAO"
      ? "Pré-seleção · toque no coração nas fotos e vídeos que mais gostou"
      : `Álbum final${contagem ? ` · ${contagem}` : ""}`;

  const extras = [];
  if (galeria.clienteNome) extras.push(`Para ${galeria.clienteNome}`);
  if (Number(galeria.expiraEm) > 0) {
    extras.push(`link válido até ${formatarData(Number(galeria.expiraEm))}`);
  }
  elInfoExtra.textContent = extras.join(" · ");
  elInfoExtra.hidden = !extras.length;

  // foto de capa desfocada atrás do cabeçalho
  const capa = galeria.capaId || midias.map(idMiniatura).find(Boolean);
  if (capa) {
    const img = new Image();
    img.onload = () => {
      elCapaFundo.style.backgroundImage = `url("${urlMiniatura(capa, 1200)}")`;
      elCapaFundo.classList.add("visivel");
    };
    img.src = urlMiniatura(capa, 1200);
  }
}

// ---------- mosaico (linhas justificadas, sem buracos) ----------
function montarMosaico() {
  tiles = midias.map((m, indice) => criarTile(m, indice));
  elGaleria.replaceChildren(...tiles);
}

function criarTile(m, indice) {
  const tile = document.createElement("div");
  tile.className = "tile";
  tile.tabIndex = 0;
  tile.setAttribute("role", "button");
  tile.style.aspectRatio = String(proporcao(m));
  const rotulo = m.nome || (m.tipo === "VIDEO" ? "Vídeo" : "Foto");
  tile.setAttribute("aria-label", `Abrir ${rotulo}`);

  const miniaturaId = idMiniatura(m);
  if (miniaturaId) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = rotulo;
    img.src = urlMiniatura(miniaturaId, 800);
    img.addEventListener("load", () => img.classList.add("carregada"));
    img.addEventListener("error", () => {
      // uma segunda tentativa em tamanho maior antes de desistir
      if (!img.dataset.tentou) {
        img.dataset.tentou = "1";
        img.src = urlMiniatura(miniaturaId, 1600);
      } else {
        tile.classList.add("quebrada");
      }
    });
    tile.appendChild(img);
  } else {
    tile.classList.add("quebrada");
  }

  const semImagem = document.createElement("span");
  semImagem.className = "sem-imagem";
  semImagem.textContent = rotulo;
  tile.appendChild(semImagem);

  if (m.tipo === "VIDEO") {
    const play = document.createElement("span");
    play.className = "play";
    play.innerHTML = SVG_PLAY;
    tile.appendChild(play);
    const duracao = formatarDuracao(m.duracaoMs);
    if (duracao) {
      const selo = document.createElement("span");
      selo.className = "duracao";
      selo.textContent = duracao;
      tile.appendChild(selo);
    }
  }

  const acao = document.createElement("button");
  acao.type = "button";
  acao.className = "acao-tile";
  if (modo === "PRESELECAO") {
    acao.innerHTML = SVG_CORACAO;
    acao.setAttribute("aria-label", `Favoritar ${rotulo}`);
    acao.setAttribute("aria-pressed", String(favoritas.has(m.id)));
    acao.classList.toggle("ativo", favoritas.has(m.id));
    tile.classList.toggle("favorita", favoritas.has(m.id));
    acao.addEventListener("click", (e) => {
      e.stopPropagation();
      alternarFavorita(m.id);
    });
  } else {
    acao.innerHTML = SVG_BAIXAR;
    acao.setAttribute("aria-label", `Baixar ${rotulo}`);
    if (!idDownload(m)) acao.hidden = true;
    acao.addEventListener("click", (e) => {
      e.stopPropagation();
      baixarUma(m);
    });
  }
  tile.appendChild(acao);

  tile.addEventListener("click", () => abrirTelaCheia(indice));
  tile.addEventListener("keydown", (e) => {
    if (e.target === tile && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      abrirTelaCheia(indice);
    }
  });
  return tile;
}

// Agrupa os tiles em linhas cuja altura é ajustada para preencher a
// largura toda — proporções variadas, sem buracos e na ordem original.
function layoutMosaico() {
  if (!tiles.length || elGaleria.hidden) return;
  const largura = elGaleria.clientWidth -
    parseFloat(getComputedStyle(elGaleria).paddingLeft) -
    parseFloat(getComputedStyle(elGaleria).paddingRight);
  if (largura <= 0) return;
  const gap = largura > 700 ? 10 : 8;
  const alturaAlvo = largura < 560 ? 185 : largura < 900 ? 225 : 250;

  const linhas = [];
  let linha = [];
  let somaProporcoes = 0;
  midias.forEach((m, i) => {
    linha.push(i);
    somaProporcoes += proporcao(m);
    const larguraNaAlturaAlvo = somaProporcoes * alturaAlvo + gap * (linha.length - 1);
    if (larguraNaAlturaAlvo >= largura) {
      linhas.push({ indices: linha, somaProporcoes, completa: true });
      linha = [];
      somaProporcoes = 0;
    }
  });
  if (linha.length) linhas.push({ indices: linha, somaProporcoes, completa: false });

  const fragmento = document.createDocumentFragment();
  for (const { indices, somaProporcoes: soma, completa } of linhas) {
    const divLinha = document.createElement("div");
    divLinha.className = "linha";
    divLinha.style.gap = `${gap}px`;
    const altura = completa
      ? (largura - gap * (indices.length - 1)) / soma
      : Math.min(alturaAlvo, (largura - gap * (indices.length - 1)) / soma);
    let larguraUsada = gap * (indices.length - 1);
    indices.forEach((i, posicao) => {
      const tile = tiles[i];
      let larguraTile = Math.floor(proporcao(midias[i]) * altura);
      // último tile da linha completa absorve o resto dos arredondamentos
      if (completa && posicao === indices.length - 1) {
        larguraTile = Math.floor(largura - larguraUsada);
      }
      larguraUsada += larguraTile;
      tile.style.width = `${larguraTile}px`;
      tile.style.height = `${Math.floor(altura)}px`;
      divLinha.appendChild(tile);
    });
    fragmento.appendChild(divLinha);
  }
  elGaleria.replaceChildren(fragmento);
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(layoutMosaico, 150);
});

// ---------- favoritas / enviar seleção ----------
function alternarFavorita(id) {
  if (favoritas.has(id)) favoritas.delete(id);
  else favoritas.add(id);
  if (selecaoEnviadaEm > 0) selecaoAlterada = true;

  const indice = midias.findIndex((m) => m.id === id);
  if (indice >= 0 && tiles[indice]) {
    const tile = tiles[indice];
    tile.classList.toggle("favorita", favoritas.has(id));
    const botao = tile.querySelector(".acao-tile");
    if (botao) {
      botao.classList.toggle("ativo", favoritas.has(id));
      botao.setAttribute("aria-pressed", String(favoritas.has(id)));
    }
  }
  if (indiceAtual === indice) atualizarAcaoTelaCheia();
  atualizarBarra();
  atualizarStatusSelecao();
}

function atualizarStatusSelecao() {
  if (modo !== "PRESELECAO" || !selecaoEnviadaEm) {
    elStatusSelecao.hidden = true;
    return;
  }
  elStatusSelecao.textContent = selecaoAlterada
    ? `✓ Seleção enviada em ${formatarDataHora(selecaoEnviadaEm)} — você alterou as favoritas, toque em “Enviar seleção” para atualizar.`
    : `✓ Seleção enviada em ${formatarDataHora(selecaoEnviadaEm)} — pode alterar e reenviar quando quiser.`;
  elStatusSelecao.hidden = false;
}

function atualizarBarra() {
  if (downloads) {
    elBotaoPrincipal.disabled = false;
    elBotaoPrincipal.textContent =
      `Cancelar downloads (${downloads.indice} de ${downloads.lista.length})`;
    return;
  }
  if (modo === "PRESELECAO") {
    elBotaoPrincipal.disabled = enviando;
    elBotaoPrincipal.textContent = enviando
      ? "Enviando seleção…"
      : `Enviar seleção (${favoritas.size})`;
  } else {
    elBotaoPrincipal.disabled = false;
    elBotaoPrincipal.textContent = "Baixar todas";
  }
}

async function enviarSelecao() {
  if (enviando) return;
  if (!favoritas.size && !selecaoEnviadaEm) {
    toast("Toque no coração das fotos e vídeos que mais gostou primeiro.");
    return;
  }
  if (Number(galeria.expiraEm) > 0 && Date.now() > Number(galeria.expiraEm)) {
    mostrarEstado(
      "Este link expirou",
      "O prazo desta galeria terminou. Fale com o estúdio se precisar de um novo link."
    );
    return;
  }
  enviando = true;
  atualizarBarra();
  const agora = Date.now();
  try {
    // só estes dois campos — é o que as regras do Firestore permitem
    await gravarSelecaoRest(
      midias.filter((m) => favoritas.has(m.id)).map((m) => m.id), agora);
    selecaoEnviadaEm = agora;
    selecaoAlterada = false;
    atualizarStatusSelecao();
    toast(`✓ Seleção enviada com ${favoritas.size} ${favoritas.size === 1 ? "favorita" : "favoritas"}. Obrigado!`, 5000);
  } catch (erro) {
    console.error("Erro ao enviar a seleção:", erro);
    toast("Não foi possível enviar agora. Confira sua conexão e tente de novo — suas favoritas continuam marcadas.", 6000);
  } finally {
    enviando = false;
    atualizarBarra();
  }
}

// ---------- downloads (álbum final) ----------
function baixarUma(m) {
  const id = idDownload(m);
  if (!id) {
    toast("Este arquivo ainda não está disponível para download.");
    return;
  }
  const a = document.createElement("a");
  a.href = urlDownload(id);
  a.target = "_blank";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function pedirBaixarTodas() {
  const lista = midias.filter((m) => idDownload(m));
  if (!lista.length) {
    toast("Nenhum arquivo disponível para download ainda.");
    return;
  }
  elModalTexto.textContent =
    `São ${lista.length} ${lista.length === 1 ? "arquivo" : "arquivos"}, baixados um por um em sequência (não é um arquivo ZIP). ` +
    "O navegador pode pedir permissão para vários downloads — aceite para todos começarem. " +
    "Em vídeos grandes, o Google Drive pode abrir uma página de confirmação; nesse caso, baixe esse vídeo pelo ícone dele na galeria.";
  elModalFundo.hidden = false;
  $("modalConfirmar").focus();
}

function iniciarBaixarTodas() {
  const lista = midias.filter((m) => idDownload(m));
  downloads = { lista, indice: 0, timer: null, iframes: [] };
  atualizarBarra();
  const passo = () => {
    if (!downloads) return;
    if (downloads.indice >= downloads.lista.length) {
      encerrarDownloads(
        "Downloads iniciados. Se algum não começar, baixe um por um pelo ícone de cada mídia."
      );
      return;
    }
    const m = downloads.lista[downloads.indice];
    downloads.indice += 1;
    atualizarBarra();
    toast(`Iniciando download ${downloads.indice} de ${downloads.lista.length}…`, 0);
    // iframe escondido dispara o download sem abrir uma aba por arquivo
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = urlDownload(idDownload(m));
    document.body.appendChild(iframe);
    downloads.iframes.push(iframe);
    downloads.timer = setTimeout(passo, 1200);
  };
  passo();
}

function encerrarDownloads(mensagem) {
  if (!downloads) return;
  clearTimeout(downloads.timer);
  const iframes = downloads.iframes;
  downloads = null;
  // dá tempo de o último download engrenar antes de remover os iframes
  setTimeout(() => iframes.forEach((f) => f.remove()), 30000);
  atualizarBarra();
  if (mensagem) toast(mensagem, 6000);
}

$("modalCancelar").addEventListener("click", () => { elModalFundo.hidden = true; });
$("modalConfirmar").addEventListener("click", () => {
  elModalFundo.hidden = true;
  iniciarBaixarTodas();
});
elModalFundo.addEventListener("click", (e) => {
  if (e.target === elModalFundo) elModalFundo.hidden = true;
});

elBotaoPrincipal.addEventListener("click", () => {
  if (downloads) {
    encerrarDownloads("Downloads cancelados. Os que já começaram continuam no navegador.");
  } else if (modo === "PRESELECAO") {
    enviarSelecao();
  } else if (modo === "FINAL") {
    pedirBaixarTodas();
  }
});

// ---------- tela cheia ----------
function abrirTelaCheia(indice) {
  indiceAtual = indice;
  elementoFocoAnterior = document.activeElement;
  elTelaCheia.hidden = false;
  document.body.style.overflow = "hidden";
  mostrarMidiaAtual();
  $("tcFechar").focus();
}

function fecharTelaCheia() {
  elTelaCheia.hidden = true;
  elTcPalco.replaceChildren(); // para o vídeo
  document.body.style.overflow = "";
  indiceAtual = -1;
  if (elementoFocoAnterior) elementoFocoAnterior.focus();
}

function navegar(delta) {
  const novo = indiceAtual + delta;
  if (novo < 0 || novo >= midias.length) return;
  indiceAtual = novo;
  mostrarMidiaAtual();
}

function mostrarMidiaAtual() {
  const m = midias[indiceAtual];
  if (!m) return;
  elTcContador.textContent = `${indiceAtual + 1} / ${midias.length}`;
  elTcNome.textContent = m.nome || "";
  elTcAnterior.disabled = indiceAtual === 0;
  elTcProxima.disabled = indiceAtual === midias.length - 1;
  atualizarAcaoTelaCheia();
  elTcPalco.replaceChildren();

  if (m.tipo === "VIDEO") {
    // final: vídeo original; pré-seleção: só a prévia protegida, se existir
    const embedId = modo === "FINAL" ? (m.originalId || m.webId || "") : (m.previaId || "");
    if (embedId) {
      const iframe = document.createElement("iframe");
      iframe.className = "tc-video";
      iframe.style.setProperty("--proporcao", String(proporcao(m)));
      iframe.src = urlEmbedVideo(embedId);
      iframe.title = m.nome || "Vídeo";
      iframe.allow = "autoplay; fullscreen; encrypted-media";
      iframe.allowFullscreen = true;
      elTcPalco.appendChild(iframe);
    } else if (m.capaId) {
      // sem prévia tocável: mostra a capa protegida
      const caixa = document.createElement("div");
      caixa.className = "tc-poster";
      const img = document.createElement("img");
      img.src = urlMiniatura(m.capaId, 1600);
      img.alt = m.nome || "Capa do vídeo";
      const aviso = document.createElement("p");
      aviso.className = "tc-aviso";
      aviso.textContent = "Prévia protegida — o vídeo completo vem no álbum final.";
      caixa.append(img, aviso);
      elTcPalco.appendChild(caixa);
    } else {
      const aviso = document.createElement("p");
      aviso.className = "tc-aviso";
      aviso.textContent = "Prévia deste vídeo indisponível no momento.";
      elTcPalco.appendChild(aviso);
    }
  } else {
    const id = idFotoGrande(m);
    if (id) {
      const img = document.createElement("img");
      img.alt = m.nome || "Foto";
      img.src = urlMiniatura(id, 2048);
      img.addEventListener("error", () => {
        if (!img.dataset.tentou) {
          img.dataset.tentou = "1";
          img.src = urlMiniatura(id, 1600);
        }
      });
      elTcPalco.appendChild(img);
    } else {
      const aviso = document.createElement("p");
      aviso.className = "tc-aviso";
      aviso.textContent = "Esta foto ainda não está disponível.";
      elTcPalco.appendChild(aviso);
    }
  }

  // pré-carrega as fotos vizinhas para deslizar sem espera
  for (const vizinho of [indiceAtual - 1, indiceAtual + 1]) {
    const vm = midias[vizinho];
    if (vm && vm.tipo !== "VIDEO") {
      const id = idFotoGrande(vm);
      if (id) new Image().src = urlMiniatura(id, 2048);
    }
  }
}

function atualizarAcaoTelaCheia() {
  const m = midias[indiceAtual];
  if (!m) return;
  if (modo === "PRESELECAO") {
    elTcAcao.hidden = false;
    elTcAcao.innerHTML = SVG_CORACAO;
    elTcAcao.classList.toggle("ativo", favoritas.has(m.id));
    elTcAcao.setAttribute("aria-pressed", String(favoritas.has(m.id)));
    elTcAcao.setAttribute(
      "aria-label",
      favoritas.has(m.id) ? "Desfavoritar" : "Favoritar"
    );
  } else {
    elTcAcao.classList.remove("ativo");
    elTcAcao.removeAttribute("aria-pressed");
    elTcAcao.innerHTML = SVG_BAIXAR;
    elTcAcao.setAttribute("aria-label", "Baixar esta mídia");
    elTcAcao.hidden = !idDownload(m);
  }
}

elTcAcao.addEventListener("click", () => {
  const m = midias[indiceAtual];
  if (!m) return;
  if (modo === "PRESELECAO") alternarFavorita(m.id);
  else baixarUma(m);
});
$("tcFechar").addEventListener("click", fecharTelaCheia);
elTcAnterior.addEventListener("click", () => navegar(-1));
elTcProxima.addEventListener("click", () => navegar(1));

document.addEventListener("keydown", (e) => {
  if (!elModalFundo.hidden && e.key === "Escape") {
    elModalFundo.hidden = true;
    return;
  }
  if (elTelaCheia.hidden) return;
  if (e.key === "Escape") fecharTelaCheia();
  else if (e.key === "ArrowLeft") navegar(-1);
  else if (e.key === "ArrowRight") navegar(1);
});

// deslizar para navegar (toque fora dos botões; dentro do iframe do
// vídeo o toque não chega aqui, por isso as setas continuam visíveis)
let toqueX = null;
elTelaCheia.addEventListener("touchstart", (e) => {
  toqueX = e.changedTouches[0].clientX;
}, { passive: true });
elTelaCheia.addEventListener("touchend", (e) => {
  if (toqueX === null) return;
  const delta = e.changedTouches[0].clientX - toqueX;
  toqueX = null;
  if (Math.abs(delta) > 55) navegar(delta < 0 ? 1 : -1);
}, { passive: true });

// ---------- início ----------
carregar();
