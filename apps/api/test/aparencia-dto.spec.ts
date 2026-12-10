import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UpdateAparenciaDto } from '../src/aparencia/dto/update-aparencia.dto';

/**
 * Estilo do totem (docs/templates/00 §3.7). Os 5 templates novos entram; o "Padrão GoGeM"
 * saiu da lista (as lojas nele foram para o GoGen na migration 20260930000000).
 */
async function erros(temaPreset: string) {
  return validate(plainToInstance(UpdateAparenciaDto, { temaPreset }));
}

describe('UpdateAparenciaDto — temaPreset', () => {
  it.each(['brasa2', 'vitrine', 'estudio', 'neon', 'diner'])(
    'aceita o template novo %s',
    async (chave) => {
      expect(await erros(chave)).toHaveLength(0);
    },
  );

  it.each(['brasa', 'gogen'])('continua aceitando %s', async (chave) => {
    expect(await erros(chave)).toHaveLength(0);
  });

  it('aceita burger até a migração das lojas para o Brasa 2.0', async () => {
    expect(await erros('burger')).toHaveLength(0);
  });

  it.each(['padrao', 'carrossel', 'BRASA2', ''])('recusa %j', async (chave) => {
    const e = await erros(chave);
    expect(e).toHaveLength(1);
    expect(e[0].property).toBe('temaPreset');
  });
});

/**
 * O vídeo do carrossel (G3 do "Criar com IA"): a `url` é a capa (o totem antigo mostra como foto) e o
 * `video` é o MP4. O `video` é opcional também no tipo "video": a aparência salva antes continua
 * passando, e o totem sem o MP4 mostra a capa.
 */
describe('UpdateAparenciaDto — o vídeo do carrossel', () => {
  const midias = (descansoMidias: unknown[]) =>
    validate(plainToInstance(UpdateAparenciaDto, { descansoMidias }));

  it('aceita a capa com o MP4 https, e o vídeo antigo sem o MP4', async () => {
    expect(
      await midias([
        {
          url: 'https://cdn.exemplo/capa.jpg',
          tipo: 'video',
          video: 'https://cdn.exemplo/v.mp4',
          titulo: 'Mister Double',
        },
        { url: 'https://cdn.exemplo/v-antigo.mp4', tipo: 'video' },
        { url: 'https://cdn.exemplo/1.jpg', tipo: 'imagem' },
      ]),
    ).toHaveLength(0);
  });

  it.each([
    ['http', 'http://cdn.exemplo/v.mp4'],
    ['sem esquema', 'cdn.exemplo/v.mp4'],
    ['javascript', 'javascript:alert(1)'],
    ['longo', `https://cdn.exemplo/${'a'.repeat(500)}.mp4`],
    ['número', 123],
  ])('recusa o MP4 %s', async (_nome, video) => {
    const e = await midias([
      { url: 'https://cdn.exemplo/capa.jpg', tipo: 'video', video },
    ]);
    expect(e).toHaveLength(1);
    expect(e[0].property).toBe('descansoMidias');
  });
});
