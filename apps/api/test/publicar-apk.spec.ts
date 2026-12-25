import { describe, expect, it, vi } from 'vitest';
import { lerManifestoDoApk } from '../src/kiosk-release/apk-manifesto';
import { KioskReleaseService } from '../src/kiosk-release/kiosk-release.service';
import type { MidiaService } from '../src/midia/midia.service';
import { apkFalso } from './apk-falso';
import { bancoFalso } from './banco-falso';

/**
 * Publicar uma versão do totem (25/12/2026). Os totens baixam e instalam sozinhos: o arquivo errado
 * tem de parar aqui, e não na loja.
 */
function publicador() {
  const banco = bancoFalso();
  const uploadBinario = vi.fn().mockResolvedValue('https://midia/a.apk');
  const service = new KioskReleaseService(banco.prisma, {
    uploadBinario,
  } as unknown as MidiaService);
  const publicar = (apk: Buffer, versionCode = 46, versionName = '0.6.15') =>
    service.publicar(
      { versionCode, versionName },
      { buffer: apk, mimetype: 'application/octet-stream', size: apk.length },
    );
  return { banco, service, publicar, uploadBinario };
}

describe('o manifesto lido do APK', () => {
  it.each([
    { utf8: false, comprimido: true },
    { utf8: true, comprimido: true },
    { utf8: false, comprimido: false },
  ])('lê o que o Android grava: %o', (forma) => {
    expect(
      lerManifestoDoApk(apkFalso({ ...forma, versionCode: 1234 })),
    ).toEqual({
      pacote: 'br.com.dms.gogem_kiosk',
      versionCode: 1234,
      versionName: '0.6.15',
      receptores: ['br.com.dms.gogem_kiosk.DonoDoAparelho'],
    });
  });

  it('recusa o arquivo pela metade em vez de ler lixo', () => {
    const apk = apkFalso();
    for (const tamanho of [0, 3, 40, apk.length - 30, apk.length - 1]) {
      expect(() => lerManifestoDoApk(apk.subarray(0, tamanho))).toThrow();
    }
  });
});

describe('publicar uma versão', () => {
  it('publica o APK do totem', async () => {
    const { banco, publicar, service } = publicador();
    await publicar(apkFalso());
    expect(banco.linhas.kioskRelease).toMatchObject([
      { versionCode: 46, versionName: '0.6.15', ativo: true },
    ]);
    expect(await service.latest()).toMatchObject({
      versionCode: 46,
      apkUrl: 'https://midia/a.apk',
      obrigatorio: false,
    });
  });

  it.each([
    [
      'a versão digitada não é a do arquivo',
      apkFalso({ versionCode: 45, versionName: '0.6.14' }),
      'O APK é a versão 0.6.14 (code 45), e o formulário diz 0.6.15 (code 46).',
    ],
    [
      'é outro app',
      apkFalso({ pacote: 'com.exemplo.outro' }),
      'Este APK é de outro app (com.exemplo.outro), não o do totem.',
    ],
    [
      'é o de teste ou o da Play',
      apkFalso({ receptores: ['androidx.profileinstaller.Receiver'] }),
      'Este APK não é o dos totens da loja',
    ],
    [
      'veio cortado',
      apkFalso().subarray(0, 200),
      'Não consegui ler este APK: o arquivo está incompleto.',
    ],
    ['não é um APK', Buffer.from('oi'), 'Arquivo não parece um APK'],
  ])('recusa quando %s, sem gravar nada', async (_caso, apk, motivo) => {
    const { banco, publicar, uploadBinario } = publicador();
    await expect(publicar(apk)).rejects.toThrow(motivo);
    expect(uploadBinario).not.toHaveBeenCalled();
    expect(banco.linhas.kioskRelease).toEqual([]);
  });
});

describe('mudar uma versão publicada', () => {
  it('pausada, os totens deixam de recebê-la; retomada, voltam', async () => {
    const { publicar, service } = publicador();
    await publicar(
      apkFalso({ versionCode: 45, versionName: '0.6.14' }),
      45,
      '0.6.14',
    );
    await publicar(apkFalso());
    expect(await service.mudar(46, { ativo: false })).toMatchObject({
      versionCode: 46,
      ativo: false,
      obrigatorio: false,
    });
    expect(await service.latest()).toMatchObject({ versionCode: 45 });
    await service.mudar(46, { ativo: true });
    expect(await service.latest()).toMatchObject({ versionCode: 46 });
  });

  it('404 para a versão que não existe', async () => {
    const { service } = publicador();
    await expect(service.mudar(99, { ativo: false })).rejects.toThrow(
      'Versão não encontrada.',
    );
  });
});
