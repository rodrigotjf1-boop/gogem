import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * A atualização do app vista pelo totem. `modo` e `situacao` são texto: um nome que esta versão da
 * API não conhece não pode recusar o sinal inteiro e deixar o totem "desligado" no painel.
 */
export class AtualizacaoNoSinalDto {
  /** silencioso | confirmacao | sem_permissao | play | indisponivel */
  @IsString()
  @MaxLength(20)
  modo!: string;

  /** em_dia | disponivel | baixando | pronta | instalando | falhou */
  @IsString()
  @MaxLength(20)
  situacao!: string;

  /** Há quanto tempo o app está aberto: é como se sabe que ele reiniciou. */
  @IsInt()
  @Min(0)
  ligadoHaSeg!: number;

  /** A versão que falta neste totem. */
  @IsOptional()
  @IsInt()
  @Min(1)
  versionCode?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  detalhe?: string;

  /** Quer sair do ar agora para atualizar. */
  @IsOptional()
  @IsBoolean()
  pedeVez?: boolean;

  /** A versão aberta já concluiu uma venda neste totem. */
  @IsOptional()
  @IsBoolean()
  vendeu?: boolean;
}

/**
 * Estado reportado pelo totem no heartbeat. Todos os campos são opcionais — o
 * totem manda o que sabe. Guardado em `Dispositivo.ultimoStatus` (Json).
 */
export class HeartbeatDto {
  @ApiPropertyOptional({ description: 'Versão do catálogo em uso no totem.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  versaoCatalogo?: number;

  @ApiPropertyOptional({ description: 'Itens na fila de reimpressão.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  filaImpressao?: number;

  @ApiPropertyOptional({ description: 'Impressora pronta para venda?' })
  @IsOptional()
  @IsBoolean()
  impressoraOk?: boolean;

  @ApiPropertyOptional({ description: 'Papel acabando (near-end)?' })
  @IsOptional()
  @IsBoolean()
  papelAcabando?: boolean;

  @ApiPropertyOptional({ description: 'Versão do app do totem.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersao?: string;

  @ApiPropertyOptional({ description: 'Atualização do app (desde a 0.6.14).' })
  @IsOptional()
  @ValidateNested()
  @Type(() => AtualizacaoNoSinalDto)
  atualizacao?: AtualizacaoNoSinalDto;
}
