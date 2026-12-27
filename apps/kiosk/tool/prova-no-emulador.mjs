// Prova, num Android 11 de verdade (o mesmo dos totens da loja), que o totem se atualiza sozinho.
//
//   node tool/prova-no-emulador.mjs <pasta dos APKs> <pasta das fotos>
//
// Quem chama é o totem-atualiza-sozinho.yml, com o emulador ligado e os APKs de
// tool/prova-montar-apks.sh. Só o servidor é de mentira: responde o que o totem pergunta e anota o
// que ele conta. O app, o Android e a instalação são de verdade. O primeiro passo que falhar para
// tudo e deixa a foto da tela, o log do Android e os últimos sinais do totem.
import { execFile } from 'node:child_process';
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { setTimeout as dormir } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const [APKS, FOTOS] = process.argv.slice(2);
if (!APKS || !FOTOS) {
  console.error('uso: node tool/prova-no-emulador.mjs <pasta dos APKs> <pasta das fotos>');
  process.exit(2);
}
mkdirSync(FOTOS, { recursive: true });

const SERIAL = process.env.SERIAL ?? 'emulator-5554';
const PACOTE = 'br.com.dms.gogem_kiosk';
const TELA = `${PACOTE}/.MainActivity`;
const MENU_DE_FABRICA = 'com.android.launcher3/.uioverrides.QuickstepLauncher';
const PORTA = 8787; // o mesmo de prova-montar-apks.sh
const PIN = '1234'; // idem
const SENHA_DA_LOJA = '480617';
const TOKEN = 'token-da-prova';
const TOOL = dirname(fileURLToPath(import.meta.url));

// ── O servidor de mentira ────────────────────────────────────────────────────

const api = {
  /** O que GET /kiosk/latest devolve. */
  versao: null,
  vez: { vez: true, motivo: null },
  /** O `painel` da sincronização; sem ele, o totem fica com a senha que tem. */
  painel: undefined,
  sincronizacoes: 0,
  semToken: [],
  codigos: [],
  sinais: [],
  avisos: [],
  baixados: [],
};

const apk = (nome) => join(APKS, `${nome}.apk`);
const soma = (nome) => createHash('sha256').update(readFileSync(apk(nome))).digest('hex');

function publicar(nome, versionCode, mais = {}) {
  api.versao = {
    versionCode,
    versionName: `prova-${versionCode}`,
    apkUrl: `http://10.0.2.2:${PORTA}/apk/${nome}`,
    sha256: soma(nome),
    notas: null,
    obrigatorio: false,
    ...mais,
  };
}

const servidor = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://prova');
  const responder = (status, corpo) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(corpo));
  };
  if (pathname.startsWith('/apk/')) {
    const nome = basename(pathname);
    api.baixados.push(nome);
    createReadStream(apk(nome)).on('error', () => res.destroy()).pipe(res);
    return;
  }
  let texto = '';
  req.on('data', (parte) => (texto += parte));
  req.on('end', () => {
    const corpo = texto ? JSON.parse(texto) : null;
    const rota = `${req.method} ${pathname.replace('/api/v1', '')}`;
    if (rota === 'POST /publico/dispositivos/parear') {
      api.codigos.push(corpo.codigo);
      return responder(201, { token: TOKEN });
    }
    // Sem o token, o totem perdeu o pareamento na troca de versão (os passos param de receber sinal)
    // ou falou antes de ler a identificação guardada (ERR-091, conferido no fim).
    if (req.headers['x-device-token'] !== TOKEN) {
      api.semToken.push(rota);
      return responder(401, { message: 'sem o token' });
    }
    switch (rota) {
      case 'GET /kiosk/latest':
        return responder(200, api.versao);
      case 'POST /dispositivos/heartbeat':
        api.sinais.push(corpo);
        return responder(201, {
          ok: true,
          atualizacao: corpo.atualizacao?.pedeVez ? api.vez : { vez: false, motivo: null },
        });
      case 'POST /telemetria/evento':
        api.avisos.push(corpo);
        return responder(201, { ok: true });
      case 'GET /catalogo/publicado':
        api.sincronizacoes++;
        return responder(200, { atualizado: false, painel: api.painel });
      default:
        return responder(404, { message: `a prova não tem ${rota}` });
    }
  });
});

// ── O aparelho ───────────────────────────────────────────────────────────────

const rodar = promisify(execFile);

async function adb(...args) {
  const { stdout } = await rodar('adb', ['-s', SERIAL, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });
  return stdout.replaceAll('\r', '');
}
const sh = (comando) => adb('shell', comando);

/** O que está na frente, se a tela está presa e quantas telas do totem há, abertas e fechando. */
async function estado() {
  const telas = await sh('dumpsys activity activities');
  const pacote = await sh(`dumpsys package ${PACOTE}`);
  const doTotem = [
    ...telas.matchAll(/\* Hist\s+#\d+: ActivityRecord\{(\w+) \S+ (\S+) t-?\d+( f)?/g),
  ].filter(([, , nome]) => nome === TELA);
  const quantas = (fechando) =>
    new Set(doTotem.filter((r) => Boolean(r[3]) === fechando).map((r) => r[1])).size;
  return {
    naFrente: /mResumedActivity: ActivityRecord\{\S+ \S+ (\S+)/.exec(telas)?.[1] ?? null,
    trava: /mLockTaskModeState=(\w+)/.exec(telas)?.[1] ?? null,
    telas: quantas(false),
    fechando: quantas(true),
    versao: Number(/versionCode=(\d+)/.exec(pacote)?.[1] ?? 0),
    processo: (await sh(`pidof ${PACOTE} || true`)).trim(),
  };
}

/** O que dá para tocar na tela, das janelas do Android também. */
async function naTela() {
  // Sem conseguir ler, o Android não avisa e deixa o arquivo da leitura anterior.
  await sh('rm -f /sdcard/tela.xml; uiautomator dump --windows /sdcard/tela.xml');
  const xml = await sh('cat /sdcard/tela.xml');
  return [...xml.matchAll(/<node\b([^>]*)>/g)].map(([, atributos]) => {
    const ler = (nome) => new RegExp(`\\s${nome}="([^"]*)"`).exec(atributos)?.[1] ?? '';
    const [x1, y1, x2, y2] = ler('bounds').match(/-?\d+/g).map(Number);
    return {
      texto: ler('text') || ler('content-desc'),
      id: ler('resource-id'),
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
    };
  });
}
const comTexto = (t) => (n) => n.texto === t;
const comId = (id) => (n) => n.id === id;

const tocarNo = (n) => sh(`input tap ${n.x} ${n.y}`);

async function tocar(oque, achar, segundos = 60) {
  const no = await esperar(`aparecer ${oque}`, segundos, async () =>
    (await naTela().catch(() => [])).find(achar),
  );
  await tocarNo(no);
}

let fotos = 0;
async function foto(nome) {
  const { stdout } = await rodar('adb', ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(join(FOTOS, `${String(++fotos).padStart(2, '0')}-${nome}.png`), stdout);
}

// ── Os passos ────────────────────────────────────────────────────────────────

async function esperar(oque, segundos, fn) {
  const fim = Date.now() + segundos * 1000;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() > fim) throw new Error(`esperei ${segundos} s: ${oque}`);
    await dormir(500);
  }
}

function conferir(certo, frase) {
  if (!certo) throw new Error(`não confere: ${frase}`);
  console.log(`  ok: ${frase}`);
}

async function passo(nome, fn) {
  const inicio = Date.now();
  console.log(`\n▶ ${nome}`);
  await fn();
  console.log(`✔ em ${Math.round((Date.now() - inicio) / 1000)} s`);
}

/**
 * Desliga e liga, como a loja faz todo dia. Daí em diante a única tela inicial aberta é a do totem,
 * e é ela que o Android reabre depois de trocar o app; antes, por baixo ainda havia a de fábrica.
 */
async function desligarELigar(comEleDesligado = () => {}) {
  const ligacao = async () =>
    (await sh('cat /proc/sys/kernel/random/boot_id; getprop ro.boottime.init').catch(() => '')).trim();
  const antes = await ligacao();
  await adb('reboot');
  comEleDesligado();
  await esperar('o Android ligar de novo', 240, async () => {
    const agora = await ligacao();
    if (!agora || agora === antes) return false;
    return (await sh('getprop sys.boot_completed').catch(() => '')).trim() === '1';
  });
}

/**
 * Enquanto troca o app, o Android tenta reabrir a tela inicial, que é ele, e cada tentativa deixa uma
 * tela para fechar. Com a trava presa ele não para mais e, em 1 minuto, cai e reinicia (ERR-087).
 */
async function conferirATroca(oque, inicio) {
  const segundos = Math.round((Date.now() - inicio) / 1000);
  const { fechando } = await estado();
  console.log(`  ${oque}: ${segundos} s, com ${fechando} tentativa(s) do Android ainda fechando`);
  // Quando o app soltou a tela e quando o Android o fechou, com a hora de cada um.
  const ordem = (await sh('logcat -d -b main,system -v time'))
    .split('\n')
    .filter((l) => l.includes('a tela foi solta') || (l.includes('Killing') && l.includes(PACOTE)));
  console.log(ordem.slice(0, 6).map((l) => `    ${l.trim()}`).join('\n') || '    (sem registro da ordem)');
  const log = await sh('logcat -d -b system -v brief');
  conferir(!log.includes('Lock Task Mode violation'), 'a tela foi solta antes da troca');
  await esperar('as tentativas do Android sumirem', 60, async () => (await estado()).fechando === 0);
}

/** Sem ser dono do aparelho, o Android pergunta se pode fixar a tela. */
async function fixarATela() {
  await tocar('a pergunta de fixar a tela', comId('com.android.systemui:id/screen_pinning_ok_button'));
  await esperar('a tela fixada', 20, async () => (await estado()).trava === 'PINNED');
}

/** O totem na frente, preso e em uma tela só, sem ninguém tocar. */
async function abertoEPreso(versao, segundos = 120) {
  const e = await esperar(`a versão ${versao} aberta e presa`, segundos, async () => {
    const e = await estado().catch(() => null);
    return e?.versao === versao && e.naFrente === TELA && e.trava === 'LOCKED' && e;
  });
  conferir(e.telas === 1, `a versão ${versao} aberta sozinha, com a tela presa e uma tela só`);
  return e;
}

/** O app morre sem ninguém tocar em nada, e tem de voltar preso. */
async function cairEVoltar(como, versao, fechar = () => sh(`am crash ${PACOTE}`)) {
  const { processo } = await estado();
  await fechar();
  await esperar('o processo novo', 60, async () => {
    const agora = (await estado().catch(() => null))?.processo;
    return agora && agora !== processo;
  });
  await abertoEPreso(versao);
  conferir(true, como);
}

const sinalDa = (versao, modo) =>
  esperar(`o sinal de vida da ${versao}`, 90, () =>
    api.sinais.find(
      (s) =>
        s.appVersao?.endsWith(`+${versao}`) &&
        s.atualizacao?.modo === modo &&
        s.atualizacao.situacao === 'em_dia',
    ),
  );

const tocarNoCanto = () => sh('for i in 1 2 3 4 5; do input tap 100 100; done');

async function abrirPorta() {
  // Com o totem ainda abrindo, os toques se perdem.
  await esperar('a tela de descanso', 60, async () =>
    (await naTela().catch(() => [])).some((n) => n.texto.startsWith('TOQUE PARA PEDIR')),
  );
  await tocarNoCanto();
}

/** Toca os números na porta do painel e espera o que tem de aparecer. */
async function digitarNaPorta(senha, aparece) {
  const teclas = await esperar('o teclado da porta', 60, async () => {
    const nos = await naTela().catch(() => []);
    const achadas = [...senha].map((d) => nos.find(comTexto(d)));
    return achadas.every(Boolean) && achadas;
  });
  for (const t of teclas) await tocarNo(t);
  await esperar(`"${aparece}"`, 60, async () =>
    (await naTela().catch(() => [])).some(comTexto(aparece)),
  );
}

async function abrirPainel(senha = PIN) {
  await abrirPorta();
  await digitarNaPorta(senha, 'PAINEL DO TOTEM');
}

/** Rola o painel até o fim e só então toca: num botão pela metade, na borda da tela, o toque se perde. */
async function tocarNoPainel(texto) {
  let antes;
  for (let i = 0; i < 8; i++) {
    const no = (await naTela().catch(() => [])).find(comTexto(texto));
    if (no && no.y === antes?.y) {
      console.log(`  toque em "${texto}", em ${no.x}, ${no.y}`);
      return tocarNo(no);
    }
    antes = no;
    await sh('input swipe 540 1300 540 700 400');
  }
  throw new Error(`não achei "${texto}" no painel`);
}

/** Menos que o minuto sem toque em que o totem volta ao descanso: se falhar, a tela ainda conta por quê. */
const NA_PERGUNTA = 25;

async function prova() {
  await new Promise((pronto) => servidor.listen(PORTA, '0.0.0.0', pronto));
  await sh('svc power stayon true; wm dismiss-keyguard');

  await passo('o totem novo é pareado e a tela fica fixada', async () => {
    await adb('install', apk('totem-45'));
    await sh(`cmd package set-home-activity ${TELA}`);
    await sh(`appops set ${PACOTE} REQUEST_INSTALL_PACKAGES allow`);
    await sh('input keyevent KEYCODE_HOME');
    await esperar('o totem abrir', 60, async () => (await estado()).naFrente === TELA);
    await esperar('o pareamento', 120, async () => {
      if (api.codigos.length) return true;
      await sh('input keyevent DEL DEL DEL DEL DEL DEL');
      await sh('input text 123456');
      await sh('input keyevent ENTER');
      await dormir(4000);
      return false;
    });
    conferir(api.codigos[0] === '123456', 'o código digitado chegou ao servidor');
    await fixarATela();
    await desligarELigar();
    await esperar('o totem abrir ao ligar', 60, async () =>
      (await estado().catch(() => null))?.naFrente === TELA,
    );
    await fixarATela();
    await foto('pareado');
  });

  const noInstalador = async () => (await estado()).naFrente?.includes('packageinstaller');

  await passo('sem ser dono do aparelho: a pergunta do Android some se ninguém toca', async () => {
    publicar('totem-46', 46);
    await esperar('a pergunta do Android', 60, noInstalador);
    await foto('pergunta-do-android');
    await esperar('o totem de volta', 150, async () => (await estado()).naFrente === TELA);
    const e = await estado();
    conferir(e.versao === 45 && e.trava === 'PINNED', 'continua na 45, com a tela fixada');
  });

  await passo('sem ser dono do aparelho: pelo painel, com o toque em Instalar', async () => {
    await abrirPainel();
    await tocarNoPainel('ATUALIZAR O APP');
    await esperar('a pergunta do Android', 60, noInstalador);
    await sh('logcat -c || true');
    await tocar('o botão Instalar', comId('android:id/button1'));
    const inicio = Date.now();
    await esperar('a 46 aberta', 120, async () => {
      const e = await estado().catch(() => null);
      return e?.versao === 46 && e.naFrente === TELA;
    });
    await conferirATroca('do toque até a versão nova na tela', inicio);
    await fixarATela();
    await sinalDa(46, 'confirmacao');
    conferir(true, 'a 46 abriu sozinha depois do toque, pareada, e a tela fixa de novo');
  });

  const roteiroDaLoja = () =>
    rodar('bash', [join(TOOL, 'totem-dono-do-aparelho.sh'), SERIAL, apk('totem-46')], {
      env: { ...process.env, MODELO: '*' },
      timeout: 300_000,
    });

  await passo('o roteiro da loja faz do GoGeM o dono do aparelho, e pode repetir', async () => {
    // Como no aparelho recém-montado: o menu de fábrica segue aberto por baixo do totem.
    await esperar('a tela solta', 20, async () => {
      await sh('am task lock stop');
      return (await estado()).trava === 'NONE';
    });
    await sh(`cmd package set-home-activity ${MENU_DE_FABRICA}`);
    await sh('input keyevent KEYCODE_HOME');
    await esperar('o menu de fábrica', 30, async () => (await estado()).naFrente === MENU_DE_FABRICA);

    for (const vez of ['primeira', 'segunda']) {
      const { stdout } = await roteiroDaLoja();
      console.log(stdout.replace(/^/gm, '    '));
      conferir(stdout.includes('PRONTO: este totem passa a atualizar sozinho.'), `${vez} vez`);
      await abertoEPreso(46);
      if (vez === 'primeira') await cairEVoltar('o app quebrar, e o menu de fábrica não aparece', 46);
    }
    await sinalDa(46, 'silencioso');
  });

  await passo('com alguém usando não baixa; sem a vez espera; com a vez entra sozinho', async () => {
    const motivo = 'o Totem 2 está atualizando';
    api.vez = { vez: false, motivo };
    await tocarNoCanto();
    await esperar('a tela do PIN', 60, async () =>
      (await naTela().catch(() => [])).some(comTexto('ACESSO RESTRITO')),
    );
    publicar('totem-47', 47);
    await dormir(20_000);
    conferir(!api.baixados.includes('totem-47'), 'com alguém na tela, nem baixou');

    await tocar('o botão VOLTAR', comTexto('VOLTAR'));
    const da47 = (mais) =>
      api.sinais.some((s) => s.atualizacao?.versionCode === 47 && mais(s.atualizacao));
    await esperar('o totem pedir a vez', 90, () => da47((a) => a.pedeVez));
    await esperar('o totem contar o que espera', 60, () => da47((a) => a.detalhe === motivo));
    const antes = await estado();
    conferir(antes.versao === 46 && antes.trava === 'LOCKED', 'sem a vez, continua vendendo na 46');

    await sh('logcat -c || true');
    const inicio = Date.now();
    api.vez = { vez: true, motivo: null };
    // As fotos seguidas mostram o que o cliente veria na troca.
    for (let i = 0; i < 8 && (await estado()).versao === 46; i++) await foto('trocando');
    await abertoEPreso(47);
    await conferirATroca('da vez até a versão nova na tela', inicio);
    await foto('entrou-sozinha');
    await sinalDa(47, 'silencioso');
  });

  await passo('o arquivo errado não entra, e o totem conta por quê', async () => {
    const casos = [
      [() => publicar('totem-48', 48, { sha256: soma('totem-47') }), 'não confere com o publicado'],
      [() => publicar('totem-48', 49), 'o arquivo é a versão 48, e a publicada é a 49'],
      [() => publicar('teste-50', 50), 'o arquivo não é o app do totem da loja'],
      [() => publicar('outra-chave-48', 48), 'o Android recusou'],
    ];
    const antes = await estado();
    for (const [publicarErrado, motivo] of casos) {
      const jaContados = api.avisos.length;
      publicarErrado();
      const aviso = await esperar(`o aviso "${motivo}"`, 90, () =>
        api.avisos.slice(jaContados).find((a) => a.detalhe?.includes(motivo)),
      );
      const e = await abertoEPreso(47, 30);
      conferir(e.processo === antes.processo, `o totem nem fechou: ${aviso.detalhe}`);
    }
    api.versao = null;
  });

  await passo('desligado e ligado, abre preso e recebe a versão que esperava', async () => {
    await desligarELigar(() => publicar('totem-48', 48));
    await abertoEPreso(48, 240);
    await sinalDa(48, 'silencioso');
    await foto('depois-de-ligar');
  });

  await passo('o app fechado à força volta sozinho, preso', async () => {
    await cairEVoltar('instalar por cima pelo ADB', 48, () => adb('install', '-r', apk('totem-48')));
    await cairEVoltar('o app quebrar', 48);
  });

  await passo('a senha da loja chega na sincronização, e a de fábrica deixa de abrir', async () => {
    const sal = randomBytes(16);
    api.painel = {
      senha: {
        sal: sal.toString('base64'),
        iteracoes: 2000,
        resumo: pbkdf2Sync(SENHA_DA_LOJA, sal, 2000, 32, 'sha256').toString('base64'),
      },
    };
    const jaFeitas = api.sincronizacoes;
    await esperar('a sincronização', 90, () => api.sincronizacoes > jaFeitas);
    await dormir(2000);
    await abrirPorta();
    await digitarNaPorta(PIN.padEnd(SENHA_DA_LOJA.length, '0'), 'Senha errada');
    await foto('senha-errada');
    await digitarNaPorta(SENHA_DA_LOJA, 'PAINEL DO TOTEM');
    conferir(true, 'a de fábrica foi recusada, e a da loja abriu o painel');
    await tocar('o botão VOLTAR AO TOTEM', comTexto('VOLTAR AO TOTEM'));
  });

  await passo('a manutenção solta a tela, e o botão Início prende de novo', async () => {
    await abrirPainel(SENHA_DA_LOJA);
    await foto('painel');
    await tocarNoPainel('SAIR DO MODO KIOSK (manutenção)');
    await tocar('o botão SAIR', comTexto('SAIR'), NA_PERGUNTA);
    await esperar('as Configurações do Android', 30, async () =>
      (await estado()).naFrente?.startsWith('com.android.settings/'),
    );
    conferir((await estado()).trava === 'NONE', 'as Configurações abertas, com a tela solta');
    await foto('manutencao');
    await sh('input keyevent KEYCODE_HOME');
    await abertoEPreso(48, 30);
  });

  await passo('o aparelho devolvido volta a pedir o toque e deixa desinstalar', async () => {
    await tocarNoPainel('DEVOLVER O APARELHO (deixa de atualizar sozinho)');
    await tocar('o botão DEVOLVER', comTexto('DEVOLVER'), NA_PERGUNTA);
    await esperar('o Android sem dono', 30, async () =>
      !(await sh('dumpsys device_policy')).includes(`package=${PACOTE}`),
    );
    await sinalDa(48, 'confirmacao');
    conferir((await adb('uninstall', PACOTE)).includes('Success'), 'o app desinstalado');
  });

  await passo('em todas as vezes que abriu, o totem só falou depois de se identificar', async () => {
    const saiu = [...new Set(api.semToken)].join(', ') || 'nada';
    conferir(saiu === 'nada', `saiu sem a identificação: ${saiu}`);
  });
}

/** O inteiro vai para os arquivos; o que costuma bastar, para a saída da execução. */
async function guardarOQueAconteceu() {
  await foto('falhou').catch(() => {});
  const guardado = {};
  for (const [nome, comando] of [
    ['log-do-android.txt', ['logcat', '-d', '-v', 'time']],
    ['telas-do-android.txt', ['shell', 'dumpsys activity activities']],
    ['dono-do-aparelho.txt', ['shell', 'dumpsys device_policy']],
  ]) {
    guardado[nome] = await adb(...comando).catch((e) => `${e.message}`);
    writeFileSync(join(FOTOS, nome), guardado[nome]);
  }
  const nos = await naTela().catch((e) => [{ texto: `sem leitura da tela: ${e.message}` }]);
  const legiveis = nos.filter((n) => n.texto).map((n) => `${n.texto} (${n.x}, ${n.y})`);
  console.error('na tela:', JSON.stringify(legiveis));
  console.error('último estado:', JSON.stringify(await estado().catch(() => null)));
  console.error('últimos sinais:', JSON.stringify(api.sinais.slice(-4), null, 1));
  console.error('últimos avisos:', JSON.stringify(api.avisos.slice(-4), null, 1));
  const doTotem = /GoGeM|flutter|LockTask|PackageInstaller|AndroidRuntime|START u0|error code|gogem_kiosk/i;
  const linhas = guardado['log-do-android.txt'].split('\n').filter((l) => doTotem.test(l));
  console.error(`log do Android, o que é do totem:\n${linhas.slice(-80).join('\n')}`);
}

try {
  await prova();
  console.log('\nPROVADO: o totem se atualiza sozinho.');
} catch (e) {
  console.error(`\n✘ ${e.message}\n${e.stdout ?? ''}${e.stderr ?? ''}`);
  await guardarOQueAconteceu();
  process.exitCode = 1;
} finally {
  servidor.closeAllConnections();
  servidor.close();
}
