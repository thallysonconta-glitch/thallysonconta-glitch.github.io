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
// Miniatura/prévia: lh3.googleusercontent.com é o caminho direto da imagem
// (o endpoint drive.google.com/thumbnail falha/redirect em alguns casos e
// deixava o álbum final sem prévia). Mantemos o thumbnail como reserva.
// Download: drive.usercontent.google.com com confirm=t baixa direto, sem a
// página intermediária de confirmação que o uc?export=download mostra em
// arquivos grandes (era o "não dá pra baixar" do álbum final).
const urlMiniatura = (id, largura) =>
  `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=w${largura}`;
const urlMiniaturaReserva = (id, largura) =>
  `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${largura}`;
const urlOriginalFoto = (id) =>
  `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=s0`;
const urlDownload = (id) =>
  `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
const urlEmbedVideo = (id) =>
  `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;

// Lista de tentativas de imagem (ids em ordem de preferência), sem repetir.
function candidatosImagem(ids, largura) {
  const vistos = new Set(); const saida = [];
  for (const id of ids) {
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    saida.push(urlMiniatura(id, largura), urlMiniaturaReserva(id, largura));
  }
  return saida;
}
// Carrega img tentando cada candidato; chama aoFalhar se nenhum funcionar.
function carregarImagem(img, candidatos, aoFalhar) {
  let i = 0;
  const tentar = () => {
    if (i >= candidatos.length) { if (aoFalhar) aoFalhar(); return; }
    img.src = candidatos[i++];
  };
  img.addEventListener("error", tentar);
  tentar();
}

// Id da imagem de capa/miniatura da mídia, conforme o modo.
// Na pré-seleção só previaId/capaId — webId/originalId nem são lidos.
function idsMiniatura(m) {
  if (modo === "PRESELECAO") return [m.capaId, m.previaId];
  return [m.capaId, m.previaId, m.webId, m.originalId];
}
function idMiniatura(m) { return idsMiniatura(m).find(Boolean) || ""; }

// Id da foto grande na tela cheia (vídeo é tratado à parte, via embed).
function idsFotoGrande(m) {
  if (modo === "PRESELECAO") return [m.previaId, m.capaId];
  return [m.webId, m.originalId, m.previaId, m.capaId];
}
function idFotoGrande(m) { return idsFotoGrande(m).find(Boolean) || ""; }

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

// Registra abertura/download (abertaEm/baixouEm) via updateMask de um campo
// só. Se as regras publicadas ainda não permitirem, falha em silêncio.
const eventosRegistrados = new Set();
function registrarEvento(campo) {
  if (!tokenGaleria || eventosRegistrados.has(campo)) return;
  eventosRegistrados.add(campo);
  const url = urlDocumento(tokenGaleria) +
    `?updateMask.fieldPaths=${campo}` +
    "&key=" + encodeURIComponent(firebaseConfig.apiKey);
  fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { [campo]: { integerValue: String(Date.now()) } } }),
  }).catch(() => {});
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
  midias = (Array.isArray(dados.midias) ? dados.midias : [])
    .filter((m) => m && typeof m === "object" && m.id &&
      (m.previaId || m.capaId || m.webId || m.originalId))
    .map((m) => {
      if (modo !== "PRESELECAO") return m;
      // Pré-seleção: descarta qualquer id de original/web que viesse no
      // documento — aqui só existem prévia protegida e capa.
      const { webId, originalId, ...resto } = m;
      return resto;
    });
  const idsValidos = new Set(midias.map((m) => m.id));
  favoritas = new Set(
    (Array.isArray(dados.favoritas) ? dados.favoritas : []).filter((id) => idsValidos.has(id))
  );
  selecaoEnviadaEm = Number(dados.selecaoEnviadaEm) || 0;
  selecaoAlterada = false;

  // Senha opcional: só se o documento trouxer senhaHash (SHA-256 hex da
  // senha). O app atual não grava esse campo, então nada muda para as
  // galerias existentes; quando gravar, a página pede a senha antes de
  // mostrar as mídias (camada extra no navegador, não substitui o link
  // secreto).
  if (typeof dados.senhaHash === "string" && dados.senhaHash.length >= 32 &&
      sessionStorage.getItem("kairos-galeria-" + tokenGaleria) !== dados.senhaHash) {
    pedirSenha(dados.senhaHash);
    return;
  }

  montarCabecalho();
  registrarEvento("abertaEm");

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

function pedirSenha(hashEsperado) {
  const caixa = $("senhaCaixa");
  elEstado.hidden = true; elGaleria.hidden = true; elBarra.hidden = true;
  caixa.hidden = false;
  const entrada = $("senhaEntrada");
  const erro = $("senhaErro");
  entrada.focus();
  const confirmar = async () => {
    const texto = entrada.value || "";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("kairos:" + tokenGaleria + ":" + texto));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex === hashEsperado.toLowerCase()) {
      sessionStorage.setItem("kairos-galeria-" + tokenGaleria, hashEsperado);
      caixa.hidden = true;
      carregar();
    } else {
      erro.hidden = false;
      entrada.select();
    }
  };
  $("senhaConfirmar").onclick = confirmar;
  entrada.onkeydown = (e) => { if (e.key === "Enter") confirmar(); };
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
    const candidatos = candidatosImagem([capa], 1200);
    let i = 0;
    img.onload = () => {
      elCapaFundo.style.backgroundImage = `url("${img.src}")`;
      elCapaFundo.classList.add("visivel");
    };
    img.onerror = () => { if (i < candidatos.length) img.src = candidatos[i++]; };
    img.src = candidatos[i++];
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

  if (idMiniatura(m)) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = rotulo;
    img.draggable = false;
    img.addEventListener("load", () => img.classList.add("carregada"));
    carregarImagem(img, candidatosImagem(idsMiniatura(m), 800),
      () => tile.classList.add("quebrada"));
    tile.appendChild(img);
  } else {
    tile.classList.add("quebrada");
  }
  const seloDownload = document.createElement("span");
  seloDownload.className = "estado-download";
  seloDownload.hidden = true;
  tile.appendChild(seloDownload);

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
  const progresso = $("progressoDownloads");
  if (downloads) {
    elBotaoPrincipal.disabled = false;
    elBotaoPrincipal.textContent =
      `Cancelar downloads (${downloads.indice} de ${downloads.lista.length})`;
    if (progresso) {
      progresso.hidden = false;
      progresso.firstElementChild.style.width =
        Math.round(downloads.indice / Math.max(1, downloads.lista.length) * 100) + "%";
    }
    return;
  }
  if (progresso) progresso.hidden = true;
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
// Estado por mídia: baixando (com % quando dá para medir) -> concluído ✓
// ou erro (toque de novo para tentar). Foto: baixa o arquivo original via
// fetch com progresso e salva pelo navegador; se o fetch falhar, cai para
// o link direto do Drive. Vídeo (arquivo grande): link direto do Drive,
// sem passar pela memória da página.
const estadoDownloads = new Map(); // id -> "baixando"|"concluido"|"erro"

function marcarDownload(m, estado, texto) {
  estadoDownloads.set(m.id, estado);
  const indice = midias.findIndex((x) => x.id === m.id);
  const tile = tiles[indice];
  if (tile) {
    const selo = tile.querySelector(".estado-download");
    if (selo) {
      selo.hidden = false;
      selo.dataset.estado = estado;
      selo.textContent = texto ||
        (estado === "baixando" ? "Baixando…" :
         estado === "concluido" ? "✓ Baixado" : "Erro — toque para tentar");
    }
  }
}

function nomeArquivo(m) {
  const nome = (m.nome || "").trim();
  if (nome) return nome;
  return (m.tipo === "VIDEO" ? "video" : "foto") + "-" + m.id.slice(0, 8);
}

function dispararLinkDireto(m) {
  const a = document.createElement("a");
  a.href = urlDownload(idDownload(m));
  a.download = nomeArquivo(m);
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function baixarFotoComProgresso(m) {
  const resposta = await fetch(urlOriginalFoto(idDownload(m)));
  if (!resposta.ok || !resposta.body) throw new Error("HTTP " + resposta.status);
  const total = Number(resposta.headers.get("content-length")) || 0;
  const leitor = resposta.body.getReader();
  const partes = []; let recebido = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    partes.push(value); recebido += value.length;
    if (total) marcarDownload(m, "baixando",
      `Baixando… ${Math.min(100, Math.round(recebido / total * 100))}%`);
  }
  const blob = new Blob(partes, { type: resposta.headers.get("content-type") || "image/jpeg" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nomeArquivo(m);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function baixarUma(m) {
  if (modo !== "FINAL") return false;
  if (!idDownload(m)) {
    marcarDownload(m, "erro", "Indisponível");
    toast("Este arquivo ainda não está disponível para download.");
    return false;
  }
  if (estadoDownloads.get(m.id) === "baixando") return false;
  marcarDownload(m, "baixando");
  registrarEvento("baixouEm");
  try {
    if (m.tipo === "VIDEO") {
      dispararLinkDireto(m);
      toast("Download do vídeo iniciado — acompanhe na barra de downloads do navegador.", 5000);
    } else {
      try {
        await baixarFotoComProgresso(m);
      } catch (e) {
        console.warn("Download direto da foto falhou, usando link do Drive:", e);
        dispararLinkDireto(m);
      }
    }
    marcarDownload(m, "concluido");
    return true;
  } catch (erro) {
    console.error("Erro no download:", erro);
    marcarDownload(m, "erro");
    toast("Não foi possível baixar agora. Confira a conexão e toque de novo.", 6000);
    return false;
  }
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
    "Você acompanha o progresso na barra inferior e pode cancelar quando quiser.";
  elModalFundo.hidden = false;
  $("modalConfirmar").focus();
}

async function iniciarBaixarTodas() {
  const lista = midias.filter((m) => idDownload(m));
  downloads = { lista, indice: 0, cancelado: false };
  atualizarBarra();
  let ok = 0, erros = 0;
  for (const m of lista) {
    if (downloads.cancelado) break;
    downloads.indice += 1;
    atualizarBarra();
    toast(`Baixando ${downloads.indice} de ${lista.length}…`, 0);
    const sucesso = await baixarUma(m);
    if (sucesso) ok++; else erros++;
    // respiro entre arquivos (vídeo grande engrena no navegador)
    await new Promise((r) => setTimeout(r, m.tipo === "VIDEO" ? 1500 : 350));
  }
  const cancelado = downloads.cancelado;
  downloads = null;
  atualizarBarra();
  toast(cancelado
    ? `Downloads cancelados (${ok} concluído(s)). Os que já começaram continuam no navegador.`
    : erros
      ? `${ok} download(s) concluído(s), ${erros} com erro — toque no selo de erro para tentar de novo.`
      : `✓ Todos os ${ok} downloads foram concluídos/iniciados.`, 7000);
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
    downloads.cancelado = true;
    elBotaoPrincipal.textContent = "Cancelando…";
    elBotaoPrincipal.disabled = true;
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
    const embedId = modo === "FINAL"
      ? (m.originalId || m.webId || m.previaId || "") : (m.previaId || "");
    if (embedId) {
      const caixa = document.createElement("div");
      caixa.className = "tc-video-caixa";
      const carregando = document.createElement("p");
      carregando.className = "tc-aviso tc-carregando";
      carregando.textContent = "Carregando vídeo…";
      const iframe = document.createElement("iframe");
      iframe.className = "tc-video";
      iframe.style.setProperty("--proporcao", String(proporcao(m)));
      iframe.src = urlEmbedVideo(embedId);
      iframe.title = m.nome || "Vídeo";
      iframe.allow = "autoplay; fullscreen; encrypted-media";
      iframe.allowFullscreen = true;
      iframe.addEventListener("load", () => carregando.remove());
      caixa.append(carregando, iframe);
      if (modo === "FINAL" && idDownload(m)) {
        const alt = document.createElement("button");
        alt.type = "button";
        alt.className = "botao-glass tc-alt";
        alt.textContent = "Vídeo não abriu? Baixar o arquivo";
        alt.addEventListener("click", () => baixarUma(m));
        caixa.appendChild(alt);
      }
      elTcPalco.appendChild(caixa);
    } else if (m.capaId || m.previaId) {
      // sem prévia tocável: mostra a capa protegida
      const caixa = document.createElement("div");
      caixa.className = "tc-poster";
      const img = document.createElement("img");
      carregarImagem(img, candidatosImagem([m.capaId, m.previaId], 1600));
      img.alt = m.nome || "Capa do vídeo";
      const aviso = document.createElement("p");
      aviso.className = "tc-aviso";
      aviso.textContent = modo === "PRESELECAO"
        ? "Prévia protegida — o vídeo completo vem no álbum final."
        : "Prévia do vídeo indisponível — baixe o arquivo pelo botão de download.";
      caixa.append(img, aviso);
      elTcPalco.appendChild(caixa);
    } else {
      const aviso = document.createElement("p");
      aviso.className = "tc-aviso";
      aviso.textContent = "Prévia deste vídeo indisponível no momento.";
      elTcPalco.appendChild(aviso);
    }
  } else {
    if (idFotoGrande(m)) {
      const caixa = document.createElement("div");
      caixa.className = "tc-foto-caixa";
      const carregando = document.createElement("p");
      carregando.className = "tc-aviso tc-carregando";
      carregando.textContent = "Carregando foto…";
      const img = document.createElement("img");
      img.alt = m.nome || "Foto";
      img.draggable = false;
      img.addEventListener("load", () => carregando.remove());
      carregarImagem(img, candidatosImagem(idsFotoGrande(m), 2048), () => {
        carregando.textContent = modo === "FINAL"
          ? "A prévia não carregou. Toque no botão de download para baixar a foto."
          : "A prévia não carregou. Confira a conexão e tente de novo.";
        img.remove();
      });
      caixa.append(carregando, img);
      elTcPalco.appendChild(caixa);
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

// ---------- proteção da pré-seleção ----------
// Camada extra no navegador: sem menu de contexto nem arrastar a imagem.
// (A proteção de verdade é o documento só trazer prévia/capa — nenhum
// arquivo original é entregue nesta etapa.)
document.addEventListener("contextmenu", (e) => {
  if (modo === "PRESELECAO" && e.target.closest(".galeria, .tela-cheia, .cabecalho"))
    e.preventDefault();
});
document.addEventListener("dragstart", (e) => {
  if (modo === "PRESELECAO") e.preventDefault();
});

// ---------- início ----------
carregar();
