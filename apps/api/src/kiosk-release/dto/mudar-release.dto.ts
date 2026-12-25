import { IsBoolean, IsOptional } from 'class-validator';

/** O que muda numa versão já publicada. O campo ausente fica como está. */
export class MudarReleaseDto {
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;

  @IsOptional()
  @IsBoolean()
  obrigatorio?: boolean;
}
