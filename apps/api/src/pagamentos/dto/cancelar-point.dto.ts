import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

/** Cancelamento da cobrança na maquininha. O corpo é opcional: o APK antigo não manda nada. */
export class CancelarPointDto {
  @ApiPropertyOptional({
    description:
      'O totem lê a resposta: se o cliente pagou no último segundo (`approved`), ele conclui a venda. ' +
      'Sem isto, o pagamento é devolvido sozinho.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  aceitaAprovado?: boolean;

  @ApiPropertyOptional({
    description:
      'O totem espera a maquininha: se a cobrança já está na tela dela, a resposta é `pending` com ' +
      '`naMaquininha`, e ele segue acompanhando até a pessoa cancelar lá (ou pagar). Sem isto, a ' +
      'resposta é "cancelada", e a cobrança que ficou barra a do próximo cliente.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  esperaMaquininha?: boolean;
}
