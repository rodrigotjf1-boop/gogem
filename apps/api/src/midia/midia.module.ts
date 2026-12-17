import { Module } from '@nestjs/common';
import { MidiaController } from './midia.controller';
import { MidiaService } from './midia.service';
import { MigracaoDaMidiaService } from './migracao-da-midia.service';

/**
 * MidiaModule — onde ficam fotos, mídias do carrossel e pacotes do totem: a pasta na VPS
 * (servida em `/arquivos`) ou o S3 de antes. A `MigracaoDaMidiaService` traz, ao subir, os
 * arquivos do Supabase para a pasta e troca os endereços no banco.
 */
@Module({
  controllers: [MidiaController],
  providers: [MidiaService, MigracaoDaMidiaService],
  exports: [MidiaService],
})
export class MidiaModule {}
