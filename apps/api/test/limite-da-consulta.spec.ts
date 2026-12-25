import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { PagamentosController } from '../src/pagamentos/pagamentos.controller';
import { PointController } from '../src/pagamentos/point.controller';

/**
 * O limite de chamadas é por endereço, e os totens da loja saem pelo mesmo: quatro vendas no cartão ao
 * mesmo tempo são 120 consultas por minuto. Sem o token do aparelho tudo aqui responde 401; o que se
 * confere é quem é barrado ANTES, pelo limite (429).
 */
@Module({
  // O mesmo limite geral do AppModule.
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
  controllers: [PagamentosController, PointController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
class SoPagamentos {}

describe('o limite de chamadas nos pagamentos do totem', () => {
  let app: NestExpressApplication;
  let base: string;
  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(SoPagamentos, {
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(() => app.close());

  /** Os status diferentes que saíram em `vezes` chamadas seguidas. */
  async function chamar(metodo: string, caminho: string, vezes: number) {
    const status = new Set<number>();
    for (let i = 0; i < vezes; i++) {
      status.add((await fetch(`${base}${caminho}`, { method: metodo })).status);
    }
    return [...status];
  }

  it.each([
    '/pagamentos/point/ord-1',
    '/pagamentos/pix/pix-1',
    '/pagamentos/status/pedido-1',
  ])('GET %s: seis totens perguntando a cada 2 s passam', async (caminho) => {
    expect(await chamar('GET', caminho, 180)).toEqual([401]);
  });

  it('o limite geral segue valendo nas outras rotas', async () => {
    expect(
      await chamar('POST', '/pagamentos/point/ord-1/cancelar', 121),
    ).toEqual([401, 429]);
  });
});
