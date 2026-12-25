import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogoModule } from '../catalogo/catalogo.module';
import { RegemImportModule } from '../integracoes/regem/regem-import.module';
import { RegemModule } from '../integracoes/regem/regem.module';
import { PagamentosModule } from '../pagamentos/pagamentos.module';
import { VendasController } from './vendas.controller';
import { VendasService } from './vendas.service';

/**
 * VendasModule — venda de totem repassada ao Regem (issue #12.2).
 *
 * Importa o AuthModule (provê o DeviceTokenGuard reusado do #14) e o RegemModule
 * (RegemSalesClient + resolver de config por tenant). PrismaService vem do
 * PrismaModule global. PagamentosModule dá o CancelamentoService: nota não emitida pelo
 * Regem → a venda é desfeita lá e o pagamento, estornado aqui. RegemImportModule atualiza o cardápio
 * na hora em que a conferência antes de cobrar acha um preço diferente; o CatalogoModule diz o que já
 * saiu da venda.
 */
@Module({
  imports: [
    AuthModule,
    RegemModule,
    RegemImportModule,
    PagamentosModule,
    CatalogoModule,
  ],
  controllers: [VendasController],
  providers: [VendasService],
  exports: [VendasService],
})
export class VendasModule {}
