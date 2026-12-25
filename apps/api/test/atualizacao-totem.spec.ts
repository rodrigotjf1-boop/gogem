import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceUser } from '../src/auth/device-token.guard';
import { DispositivoDeviceController } from '../src/dispositivo/dispositivo-device.controller';
import { DispositivoService } from '../src/dispositivo/dispositivo.service';
import { HeartbeatDto } from '../src/dispositivo/dto/heartbeat.dto';
import {
  AtualizacaoTotemService,
  type VezDeAtualizar,
} from '../src/kiosk-release/atualizacao-totem.service';
import { KioskReleaseService } from '../src/kiosk-release/kiosk-release.service';
import type { MidiaService } from '../src/midia/midia.service';
import { TenantContext } from '../src/tenant/tenant-context';
import { apkFalso } from './apk-falso';
import { bancoFalso, type Linha } from './banco-falso';

/**
 * A vez de cada totem trocar de versão (25/12/2026): um por loja, e os outros só depois de o
 * primeiro vender com a versão nova. Pela porta de verdade (o sinal de vida), com o banco em memória
 * e o relógio na mão do teste.
 */

/** O mesmo ValidationPipe do main.ts. */
const porta = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const abrir = (corpo: unknown): Promise<HeartbeatDto> =>
  porta.transform(corpo, { type: 'body', metatype: HeartbeatDto });

const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;

function bancada() {
  const banco = bancoFalso();
  const releases = new KioskReleaseService(banco.prisma, {
    uploadBinario: async () => 'https://exemplo/a.apk',
  } as unknown as MidiaService);
  const controller = new DispositivoDeviceController(
    new DispositivoService(banco.prisma),
    new AtualizacaoTotemService(banco.prisma, releases),
  );

  /** Um totem ligado agora, na versão 45. */
  const totem = (nome: string, loja = 'loja-1') => {
    const linha = banco.por('dispositivo', {
      tenantId: loja,
      nome,
      ativo: true,
      pareado: true,
      ultimoHeartbeat: null,
      ultimoStatus: null,
    });
    let ligadoEm = Date.now();
    const eu = {
      linha,
      build: 45,
      vendeu: false,
      impressoraOk: true,
      reiniciar(versao?: number) {
        const build = versao ?? eu.build;
        eu.vendeu &&= build === eu.build;
        eu.build = build;
        ligadoEm = Date.now();
      },
      async sinal(atualizacao: Linha = {}): Promise<VezDeAtualizar> {
        const dto = await abrir({
          impressoraOk: eu.impressoraOk,
          appVersao: `0.6.14+${eu.build}`,
          atualizacao: {
            modo: 'silencioso',
            situacao: 'em_dia',
            ligadoHaSeg: Math.floor((Date.now() - ligadoEm) / 1000),
            vendeu: eu.vendeu,
            ...atualizacao,
          },
        });
        const r = await TenantContext.run({ tenantId: loja }, () =>
          controller.heartbeat({ deviceId: linha.id } as DeviceUser, dto),
        );
        expect(r.ok).toBe(true);
        return r.atualizacao;
      },
      /** `true` = recebeu a vez; senão, o motivo. */
      async pedir(versionCode = 46): Promise<true | string | null> {
        const r = await eu.sinal({
          situacao: 'pronta',
          versionCode,
          pedeVez: true,
        });
        expect(r.vez).toBe(r.motivo === null);
        return r.vez || r.motivo;
      },
      /** O caminho feliz: recebe a vez, troca de versão em 1 minuto e volta. */
      async atualizar(versionCode = 46): Promise<void> {
        expect(await eu.pedir(versionCode)).toBe(true);
        passar(MINUTO);
        eu.reiniciar(versionCode);
        await eu.sinal();
      },
      na: (versionCode: number) =>
        banco.linhas.atualizacaoTotem.find(
          (l) => l.dispositivoId === linha.id && l.versionCode === versionCode,
        ),
    };
    return eu;
  };

  const publicar = (versionCode: number, mais: Linha = {}) =>
    banco.por('kioskRelease', {
      versionCode,
      versionName: `0.6.${versionCode - 31}`,
      apkUrl: 'https://exemplo/a.apk',
      sha256: 'a'.repeat(64),
      ...mais,
    });

  return { banco, totem, publicar, releases };
}

const passar = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T18:00:00Z') });
});
afterEach(() => vi.useRealTimers());

describe('a vez de atualizar', () => {
  it('um totem por vez, e os outros só depois de o primeiro vender', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2, t3] = ['Totem 1', 'Totem 2', 'Totem 3'].map((n) => totem(n));
    publicar(46);

    expect(await t1.pedir()).toBe(true);
    expect(await t2.pedir()).toBe('o Totem 1 está atualizando');
    passar(MINUTO);
    t1.reiniciar(46);
    await t1.sinal();

    const esperando =
      'esperando o Totem 1 fazer a primeira venda na versão nova';
    expect(await t2.pedir()).toBe(esperando);
    // Ficar ligado não prova: sem venda, a versão pode ter quebrado o pagamento.
    passar(20 * MINUTO);
    await t1.sinal();
    expect(await t2.pedir()).toBe(esperando);

    t1.vendeu = true;
    await t1.sinal();
    expect(await t2.pedir()).toBe(true);
    // A prova vale para a loja: o terceiro só espera o segundo voltar.
    expect(await t3.pedir()).toBe('o Totem 2 está atualizando');
    passar(MINUTO);
    t2.reiniciar(46);
    await t2.sinal();
    expect(await t3.pedir()).toBe(true);
  });

  it('vender logo ao voltar ainda não prova: precisa seguir ligado', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    await t1.atualizar();
    t1.vendeu = true;
    passar(5 * MINUTO);
    await t1.sinal();
    expect(await t2.pedir()).toContain('esperando o Totem 1');
    passar(5 * MINUTO);
    await t1.sinal();
    expect(await t2.pedir()).toBe(true);
  });

  it('a impressora que parou com a versão nova segura os outros', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    await t1.atualizar();
    t1.vendeu = true;
    t1.impressoraOk = false;
    passar(4 * DIA);
    await t1.sinal();
    expect(await t2.pedir()).toContain('esperando o Totem 1');
  });

  it('dois totens pedindo no mesmo instante: um só recebe', async () => {
    const { totem, publicar } = bancada();
    const totens = [1, 2, 3, 4].map((n) => totem(`Totem ${n}`));
    publicar(46);
    const r = await Promise.all(totens.map((t) => t.pedir()));
    expect(r.filter((x) => x === true)).toHaveLength(1);
  });

  it('a versão instalada à mão também precisa vender antes', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    t1.reiniciar(46);
    await t1.sinal({ modo: 'confirmacao' });
    expect(await t2.pedir()).toContain('esperando o Totem 1');
  });

  it('a obrigatória não espera a prova, mas continua uma por vez', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2, t3] = ['Totem 1', 'Totem 2', 'Totem 3'].map((n) => totem(n));
    publicar(46, { obrigatorio: true });
    await t1.atualizar();
    expect(await t2.pedir()).toBe(true);
    expect(await t3.pedir()).toBe('o Totem 2 está atualizando');
  });

  it('uma loja não segura a outra', async () => {
    const { totem, publicar } = bancada();
    const aqui = totem('Totem 1');
    const la = totem('Totem 1', 'loja-2');
    publicar(46);
    expect(await aqui.pedir()).toBe(true);
    expect(await la.pedir()).toBe(true);
  });

  it('a versão pausada, trocada ou já instalada não dá a vez', async () => {
    const { totem, publicar } = bancada();
    const t = totem('Totem 1');
    const v46 = publicar(46, { ativo: false });
    expect(await t.pedir()).toBe('a versão publicada mudou');
    v46.ativo = true;
    publicar(47);
    expect(await t.pedir(46)).toBe('a versão publicada mudou');
    t.reiniciar(47);
    expect(await t.pedir(47)).toBe('a versão publicada mudou');
  });
});

describe('quando a troca não dá certo', () => {
  it('quem recebeu a vez e voltou a ser usado a devolve, sem gastar tentativa', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    expect(await t1.pedir()).toBe(true);
    passar(4 * MINUTO);
    // Dentro do prazo a vez continua dele.
    expect(await t1.pedir()).toBe(true);
    passar(2 * MINUTO);
    await t1.sinal({ situacao: 'pronta', versionCode: 46 });
    expect(await t2.pedir()).toBe(true);
    expect(t1.na(46)).toMatchObject({ situacao: 'esperando', tentativas: 0 });
  });

  it('o arquivo recusado fica anotado e libera os outros', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    expect(await t1.pedir()).toBe(true);
    passar(MINUTO);
    await t1.sinal({
      situacao: 'falhou',
      versionCode: 46,
      detalhe: 'o arquivo é de outro app',
    });
    expect(t1.na(46)).toMatchObject({
      situacao: 'falhou',
      tentativas: 1,
      detalhe: 'o arquivo é de outro app',
    });
    expect(await t2.pedir()).toBe(true);
  });

  it('o totem que reiniciou e continua na versão antiga conta como falha', async () => {
    const { totem, publicar } = bancada();
    const t = totem('Totem 1');
    publicar(46);
    passar(20 * MINUTO);
    expect(await t.pedir()).toBe(true);
    passar(MINUTO);
    t.reiniciar();
    await t.sinal();
    expect(t.na(46)).toMatchObject({ situacao: 'falhou', tentativas: 1 });
  });

  it('o sinal que chega atrasado não parece um reinício', async () => {
    const { totem, publicar } = bancada();
    const t = totem('Totem 1');
    publicar(46);
    expect(await t.pedir()).toBe(true);
    passar(MINUTO);
    // Saiu do totem com 55 s de app aberto e levou 5 s para chegar.
    await t.sinal({ situacao: 'pronta', versionCode: 46, ligadoHaSeg: 55 });
    expect(t.na(46)).toMatchObject({ situacao: 'instalando', tentativas: 0 });
  });

  it('enquanto instala, a vez é dele', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    expect(await t1.pedir()).toBe(true);
    passar(10 * MINUTO);
    await t1.sinal({ situacao: 'instalando', versionCode: 46 });
    expect(await t2.pedir()).toBe('o Totem 1 está atualizando');
  });

  it('para depois de 5 tentativas, e o arquivo novo da mesma versão zera a conta', async () => {
    const { totem, publicar, banco, releases } = bancada();
    const t = totem('Totem 1');
    publicar(46);
    for (let i = 0; i < 5; i++) {
      expect(await t.pedir()).toBe(true);
      passar(MINUTO);
      await t.sinal({ situacao: 'falhou', versionCode: 46, detalhe: 'x' });
      passar(30 * MINUTO);
    }
    expect(await t.pedir()).toBe('não entrou em 5 tentativas');
    const apk = apkFalso();
    await releases.publicar(
      { versionCode: 46, versionName: '0.6.15' },
      { buffer: apk, mimetype: '', size: apk.length },
    );
    expect(banco.linhas.kioskRelease).toHaveLength(1);
    expect(await t.pedir()).toBe(true);
  });

  it('o totem que não voltou segura os outros até alguém resolver', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    expect(await t1.pedir()).toBe(true);
    passar(16 * MINUTO);
    expect(await t2.pedir()).toBe('o Totem 1 não voltou da atualização');
    passar(30 * DIA);
    expect(await t2.pedir()).toBe('o Totem 1 não voltou da atualização');
    t1.linha.ativo = false;
    expect(await t2.pedir()).toBe(true);
    expect(t1.na(46)).toMatchObject({
      situacao: 'falhou',
      detalhe: 'o totem foi desativado',
    });
  });

  it('a versão seguinte passa por cima de quem não voltou da anterior', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    expect(await t1.pedir()).toBe(true);
    passar(DIA);
    publicar(47);
    expect(await t2.pedir(47)).toBe(true);
    // O primeiro volta já na 47, posta à mão: a vez da 46 não fica presa.
    t1.reiniciar(47);
    await t1.sinal();
    expect(t1.na(46)).toMatchObject({ situacao: 'instalada' });
  });

  it('o totem que ninguém usa segura os outros por 3 dias, e o que sumiu, por 7', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    await t1.atualizar();
    passar(4 * DIA);
    expect(await t2.pedir()).toContain('esperando o Totem 1');
    passar(4 * DIA);
    expect(await t2.pedir()).toBe(true);

    const outra = bancada();
    const [a, b] = [outra.totem('Totem 1'), outra.totem('Totem 2')];
    outra.publicar(46);
    await a.atualizar();
    passar(3 * DIA + MINUTO);
    await a.sinal();
    expect(await b.pedir()).toBe(true);
  });

  it('sem impressora, espera outro provar; se nenhum imprime, vai', async () => {
    const { totem, publicar } = bancada();
    const [t1, t2] = [totem('Totem 1'), totem('Totem 2')];
    publicar(46);
    t1.impressoraOk = false;
    await t2.sinal();
    expect(await t1.pedir()).toBe(
      'a impressora deste totem não está pronta: outro vai primeiro',
    );
    t2.impressoraOk = false;
    await t2.sinal();
    expect(await t1.pedir()).toBe(true);
  });
});

describe('o sinal de vida', () => {
  const contrato = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'sinal-do-totem.json'), 'utf8'),
  ) as {
    sinais: { caso: string; corpo: Linha }[];
    respostas: Record<string, Linha>;
  };

  it.each(contrato.sinais)('aceita o que o totem manda: $caso', async (s) => {
    const dto = await abrir(s.corpo);
    expect(JSON.parse(JSON.stringify(dto))).toEqual(s.corpo);
  });

  it('responde no formato que o totem lê', async () => {
    const { totem, publicar } = bancada();
    const t = totem('Totem 1');
    publicar(46);
    const formato = (o: Linha) => Object.keys(o).sort();
    const esperado = formato(contrato.respostas['com a vez'].atualizacao);
    expect(formato(await t.sinal())).toEqual(esperado);
    const pedido = { situacao: 'pronta', versionCode: 46, pedeVez: true };
    expect({ ok: true, atualizacao: await t.sinal(pedido) }).toEqual(
      contrato.respostas['com a vez'],
    );
  });

  it('o totem com o app antigo segue como sempre foi', async () => {
    const { banco, totem } = bancada();
    const t = totem('Totem 1');
    const controller = new DispositivoDeviceController(
      new DispositivoService(banco.prisma),
      new AtualizacaoTotemService(
        banco.prisma,
        new KioskReleaseService(banco.prisma, {} as MidiaService),
      ),
    );
    const r = await TenantContext.run({ tenantId: 'loja-1' }, async () =>
      controller.heartbeat(
        { deviceId: t.linha.id } as DeviceUser,
        await abrir({ appVersao: '0.6.10+41', filaImpressao: 0 }),
      ),
    );
    expect(r).toEqual({ ok: true, atualizacao: { vez: false, motivo: null } });
    expect(t.linha.ultimoStatus).toMatchObject({ appVersao: '0.6.10+41' });
    expect(banco.linhas.atualizacaoTotem).toEqual([]);
  });

  it('a conta da vez que quebra não derruba o sinal', async () => {
    const { banco, totem, publicar } = bancada();
    const t = totem('Totem 1');
    publicar(46);
    vi.spyOn(banco.prisma.atualizacaoTotem, 'findMany').mockRejectedValue(
      new Error('banco fora'),
    );
    expect(await t.pedir()).toBe('o servidor não conseguiu conferir a vez');
    expect(t.linha.ultimoHeartbeat).toBeInstanceOf(Date);
  });
});
