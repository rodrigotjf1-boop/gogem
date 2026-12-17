import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Login do Console da Distribuição (usuário da organização/DMS). */
export class OrgLoginDto {
  @ApiProperty({ example: 'dms@gogem.com.br' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '••••••••' })
  @IsString()
  @MinLength(1)
  senha!: string;

  /**
   * O código de 6 números do app autenticador (AG0, A22). Vai na segunda volta,
   * depois de a entrada responder `{ mfaRequerido: true }`.
   */
  @ApiPropertyOptional({ example: '123456' })
  @IsOptional()
  @IsString()
  @MaxLength(12)
  codigo?: string;
}

/** O código do app autenticador que confirma o cadastro do segundo fator (AG0, A22). */
export class OrgMfaConfirmarDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\s*\d{6}\s*$/, { message: 'O código tem 6 números.' })
  codigo!: string;
}
