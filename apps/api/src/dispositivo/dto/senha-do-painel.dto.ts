import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

/** A senha nova do painel do totem. O tamanho é fixo: o teclado do totem confere no 6º número. */
export class SenhaDoPainelDto {
  @ApiProperty({ description: 'A senha nova: 6 números.' })
  @Matches(/^[0-9]{6}$/, { message: 'A senha do painel tem 6 números.' })
  senha!: string;
}
