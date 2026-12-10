import { Module } from '@nestjs/common';

import { AuthModule } from '../../auth/auth.module';
import { GraphCliqueService } from './graph-clique.service';
import { GraphController } from './graph.controller';
import { GraphPortaService } from './graph-porta.service';

/**
 * GraphModule — o GoGeM como aplicativo do DMS Graph (plano "Criar com IA" do carrossel). G1: ligar
 * a empresa pelo clique. A G2 e a G3 (a gaveta de criar imagem e vídeo) chamam a porta pelo
 * `GraphPortaService`. PrismaService e AuditoriaService são globais.
 */
@Module({
  imports: [AuthModule],
  controllers: [GraphController],
  providers: [GraphPortaService, GraphCliqueService],
  exports: [GraphPortaService],
})
export class GraphModule {}
