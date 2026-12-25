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
}
