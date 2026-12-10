import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** "Ligar" e "Pedir mais": as permissões opcionais pedidas agora (vazio no primeiro ligar). */
export class LigarGraphDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  pedir?: string[];
}

/** O que o DMS Graph devolveu ao navegador na volta (o painel repassa tal como veio). */
export class VoltaDoGraphDto {
  @IsOptional()
  @IsString()
  @MaxLength(400)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  iss?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  error?: string;
}

/** O CNPJ da empresa, informado uma vez pelo presidente na janela de ligar (com ou sem pontuação). */
export class CnpjDaEmpresaDto {
  @IsString()
  @MaxLength(30)
  cnpj!: string;
}
