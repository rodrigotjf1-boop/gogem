import { IsIn, IsInt, IsString, Matches } from 'class-validator';
import { VALORES_TESTE } from '../point-teste.service';

/**
 * Id da maquininha na Orders API: `<modelo>__<serial>`, mandado ao MP exatamente como a
 * lista dele devolve. O serial REAL pode ter hífen (`PAX_Q92__Q92-…`, que os exemplos da
 * doc não mostram — ERR-053): a regra só barra o que não é id (espaço, barra, outros
 * símbolos). O id vai no CORPO da chamada ao MP, nunca no caminho.
 */
export const ID_DA_MAQUININHA = /^[A-Za-z0-9_.-]{1,60}__[A-Za-z0-9_.-]{1,60}$/;

/** Passa uma maquininha da conta para o modo PDV. */
export class ModoPdvDto {
  @IsString()
  @Matches(ID_DA_MAQUININHA, { message: 'Maquininha inválida.' })
  terminalId!: string;
}

/** Cobrança de teste: a maquininha e um dos valores permitidos (R$ 1, 2 ou 5). */
export class CriarTesteDto {
  @IsString()
  @Matches(ID_DA_MAQUININHA, { message: 'Maquininha inválida.' })
  terminalId!: string;

  @IsInt()
  @IsIn([...VALORES_TESTE], {
    message: 'O teste aceita só R$ 1,00, R$ 2,00 ou R$ 5,00.',
  })
  valorCentavos!: number;
}
