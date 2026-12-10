import { Module } from '@nestjs/common';

import { AuthModule } from '../../auth/auth.module';
import { MidiaModule } from '../../midia/midia.module';
import { GraphCliqueService } from './graph-clique.service';
import { GraphCriacaoController } from './graph-criacao.controller';
import { GraphCriacaoService } from './graph-criacao.service';
import { GraphController } from './graph.controller';
import { GraphPortaService } from './graph-porta.service';

/**
 * GraphModule — o GoGeM como aplicativo do DMS Graph (plano "Criar com IA" do carrossel). G1: ligar
 * a empresa pelo clique. G2: a gaveta "Criar com IA" (a imagem e o GIF), que chama a porta pelo
 * `GraphPortaService` e guarda o resultado no armazenamento do GoGeM (`MidiaService`).
 * PrismaService e AuditoriaService são globais.
 */
@Module({
  imports: [AuthModule, MidiaModule],
  controllers: [GraphController, GraphCriacaoController],
  providers: [GraphPortaService, GraphCliqueService, GraphCriacaoService],
  exports: [GraphPortaService],
})
export class GraphModule {}
