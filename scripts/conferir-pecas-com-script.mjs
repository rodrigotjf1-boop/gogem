// A política das peças (AG0, A45), conferida depois do `pnpm install` (o CI roda no job `js`).
//
// 1) Toda dependência instalada com script de instalação (preinstall, install, postinstall, ou o binding.gyp que o
//    pnpm compila) tem de estar decidida no package.json da raiz: em "pnpm.onlyBuiltDependencies" (libera: o pnpm
//    roda o script) ou em "pnpm.ignoredBuiltDependencies" (nega). Com a primeira lista presente, o pnpm 9 já não roda
//    o script de quem não está nela; a segunda registra que a peça foi revisada e negada. Peça nova com script e sem
//    decisão PARA o CI aqui, como o strictDepBuilds do pnpm 10 faria.
// 2) O pnpm-lock.yaml não traz peça vinda de git nem de endereço solto (tarball fora do registro).
//
// Peça nova com script: ler o que o script faz e pôr o nome numa das duas listas.
// Uso: node scripts/conferir-pecas-com-script.mjs [raiz=.] [node_modules=<raiz>/node_modules]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const raiz = process.argv[2] ?? '.';
const pastaDosModulos = process.argv[3] ?? join(raiz, 'node_modules');
const pacote = JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8'));
const liberadas = new Set(pacote.pnpm?.onlyBuiltDependencies ?? []);
const negadas = new Set(pacote.pnpm?.ignoredBuiltDependencies ?? []);
const problemas = [];

if (!Array.isArray(pacote.pnpm?.onlyBuiltDependencies)) {
  problemas.push('falta "pnpm.onlyBuiltDependencies" no package.json da raiz: sem ela, o pnpm 9 roda o script de toda peça');
}
for (const nome of liberadas) {
  if (negadas.has(nome)) problemas.push(`${nome} está liberada e negada ao mesmo tempo`);
}

// 1) As peças instaladas. Cada pasta de node_modules/.pnpm é "<nome com + no lugar da />@<versão>[_<pares>]".
const virtual = join(pastaDosModulos, '.pnpm');
if (!existsSync(virtual)) {
  console.error(`Não achei ${virtual}: rode o pnpm install antes.`);
  process.exit(2);
}
const comScript = new Map();
for (const entrada of readdirSync(virtual)) {
  const m = /^(@[^+@]+\+[^@]+|[^@]+)@([^_]+)/.exec(entrada);
  if (!m) continue;
  const nome = m[1].replace('+', '/');
  const arquivo = join(virtual, entrada, 'node_modules', ...nome.split('/'), 'package.json');
  if (!existsSync(arquivo)) continue;
  const p = JSON.parse(readFileSync(arquivo, 'utf8'));
  const s = p.scripts ?? {};
  const tipos = ['preinstall', 'install', 'postinstall'].filter((k) => s[k]);
  if (!s.preinstall && !s.install && existsSync(join(arquivo, '..', 'binding.gyp'))) tipos.push('binding.gyp');
  if (tipos.length) comScript.set(`${p.name}@${p.version}`, { nome: p.name, tipos });
}
for (const [peca, { nome, tipos }] of [...comScript].sort()) {
  if (!liberadas.has(nome) && !negadas.has(nome)) {
    problemas.push(`peça com script de instalação (${tipos.join(', ')}) sem decisão: ${peca}`);
  }
}

// 2) O lock: só peças do registro.
const lock = readFileSync(join(raiz, 'pnpm-lock.yaml'), 'utf8');
for (const linha of lock.split('\n')) {
  if (/resolution: \{[^}]*\b(tarball|repo|commit):/.test(linha)) {
    problemas.push(`peça de fora do registro no pnpm-lock.yaml: ${linha.trim()}`);
  }
}

if (problemas.length) {
  console.error('A política das peças (A45) não fecha:');
  for (const p of problemas) console.error(`  - ${p}`);
  if (problemas.some((p) => !p.startsWith('peça de fora do registro'))) {
    console.error(
      'Peça com script: ler o que ele faz e pôr o nome em "pnpm.onlyBuiltDependencies" (libera) ou em ' +
        '"pnpm.ignoredBuiltDependencies" (nega), no package.json da raiz.',
    );
  }
  if (problemas.some((p) => p.startsWith('peça de fora do registro'))) {
    console.error('Peça de fora do registro: trocar pela versão publicada no registro do npm.');
  }
  process.exit(1);
}
const lista = [...comScript].sort().map(([peca, { nome }]) => `${peca} (${liberadas.has(nome) ? 'liberada' : 'negada'})`);
console.log(`Peças com script de instalação: ${comScript.size}, todas decididas: ${lista.join(', ') || '-'}.`);
console.log('pnpm-lock.yaml: só peças do registro.');
