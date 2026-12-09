import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Renomeia um totem. Muda só o nome que o painel mostra (Auto atendimentos,
 * Testar maquininha): o aparelho não guarda o nome, e o pareamento, o token e a
 * maquininha vinculada continuam como estão.
 */
export class RenomearDispositivoDto {
  @ApiProperty({ description: 'Novo nome do totem.', example: 'Totem 4' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nome!: string;
}
