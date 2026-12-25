import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import {
  DeviceTokenGuard,
  type DeviceUser,
} from '../src/auth/device-token.guard';
import { EstornoTotemDto } from '../src/pagamentos/dto/estorno-totem.dto';
import { PagamentosController } from '../src/pagamentos/pagamentos.controller';

/**
 * Rota de estorno do totem — o CONTRATO com o Regem (#574): o servidor da loja repassa
 * exatamente `pagamentos/estorno` para a nuvem do GoGeM. Mudar o caminho quebra o
 * estorno em toda loja com servidor local, calado.
 */
describe('POST /pagamentos/estorno — contrato', () => {
  const handler = PagamentosController.prototype.estornar;

  it('existe em pagamentos/estorno, é POST e exige o token do aparelho', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PagamentosController)).toBe(
      'pagamentos',
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('estorno');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(
      DeviceTokenGuard,
    );
  });

  it('leva o prazo de 72 h, a etapa e o registro do aparelho', async () => {
    const estornarPeloTotem = vi.fn().mockResolvedValue({});
    const porta = new PagamentosController(
      {} as never,
      {} as never,
      { estornarPeloTotem } as never,
    );
    const itens = [{ codigoPdv: 'X1', quantidade: 2 }];

    await porta.estornar({ deviceId: 'totem-1' } as DeviceUser, {
      orderId: 'o1',
      motivo: 'Venda recusada',
      etapa: 'recusada',
      senha: 12,
      itens,
    });

    expect(estornarPeloTotem).toHaveBeenCalledWith('o1', 'Venda recusada', {
      prazoMs: 72 * 60 * 60 * 1000,
      etapa: 'recusada',
      registro: { dispositivoId: 'totem-1', senha: 12, itens },
    });
  });
});

describe('EstornoTotemDto — validação', () => {
  const valido = {
    orderId: '9b1c0f7e-0000-4000-8000-000000000001',
    motivo: 'NFC-e não emitida (rejeitada 778): NCM inexistente',
    etapa: 'rejeitada',
  };

  it('aceita o corpo mínimo do totem', async () => {
    expect(
      await validate(plainToInstance(EstornoTotemDto, valido)),
    ).toHaveLength(0);
  });

  it('aceita senha e itens (registro do servidor da loja)', async () => {
    const dto = plainToInstance(EstornoTotemDto, {
      ...valido,
      senha: 12,
      itens: [{ codigoPdv: 'X1', quantidade: 2 }],
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('recusa sem orderId ou sem motivo', async () => {
    const semOrder = await validate(
      plainToInstance(EstornoTotemDto, { motivo: 'x' }),
    );
    expect(semOrder.some((e) => e.property === 'orderId')).toBe(true);
    const semMotivo = await validate(
      plainToInstance(EstornoTotemDto, { orderId: 'o1' }),
    );
    expect(semMotivo.some((e) => e.property === 'motivo')).toBe(true);
  });

  it('recusa item inválido (quantidade zero)', async () => {
    const errs = await validate(
      plainToInstance(EstornoTotemDto, {
        ...valido,
        itens: [{ codigoPdv: 'X1', quantidade: 0 }],
      }),
    );
    expect(errs.some((e) => e.property === 'itens')).toBe(true);
  });
});
