import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../../auth/current-user.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import type { AuthenticatedUser } from '../../auth/jwt.strategy';
import { Roles } from '../../auth/roles.decorator';
import { RolesGuard } from '../../auth/roles.guard';
import {
  FOTO_MAX_BYTES,
  FOTOS_MAX,
  VIDEO_DA_LOJA_MAX_BYTES,
  type ArquivoEnviado,
} from './graph-criacao.regras';
import { GraphCriacaoService, type QuemCria } from './graph-criacao.service';

/**
 * O "Criar com IA" do carrossel (G2 do plano): a gaveta do painel em Aparência › Carrossel. Do
 * gerente para cima (quem edita a aparência). Tudo pelo tenant da sessão; o corpo é conferido
 * campo a campo nas regras (`graph-criacao.regras.ts`) — nada de DTO com `whitelist`, que
 * descartaria calado o campo a mais (o pedido com campo desconhecido é recusado com o nome dele).
 */
@ApiTags('integracoes')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('gerente')
@Controller('graph/criacoes')
export class GraphCriacaoController {
  constructor(private readonly criacoes: GraphCriacaoService) {}

  /** As criações dos últimos 7 dias (as não descartadas), a mais nova primeiro. */
  @Get()
  listar(@CurrentUser() user: AuthenticatedUser) {
    return this.criacoes.listar(quem(user));
  }

  /**
   * Cria a imagem. Multipart: o campo `dados` (o pedido em JSON) e até 3 arquivos no campo
   * `fotos` (só na origem "enviar fotos"). O limite do multer é a primeira barreira; as regras
   * conferem de novo o tamanho, a soma e o tipo pelos bytes.
   */
  @Post('imagem')
  @HttpCode(200)
  @UseInterceptors(
    FilesInterceptor('fotos', FOTOS_MAX, {
      limits: {
        fileSize: FOTO_MAX_BYTES,
        files: FOTOS_MAX,
        fields: 1,
        fieldSize: 32 * 1024,
        parts: FOTOS_MAX + 1,
      },
    }),
  )
  criarImagem(
    @CurrentUser() user: AuthenticatedUser,
    @Body('dados') dados: unknown,
    @UploadedFiles() fotos?: ArquivoEnviado[],
  ) {
    return this.criacoes.criarImagem(quem(user), dados, fotos ?? []);
  }

  /** Cria o movimento simples (GIF) a partir de uma imagem do produto, de uma criação ou do carrossel. */
  @Post('gif')
  @HttpCode(200)
  criarGif(@CurrentUser() user: AuthenticatedUser, @Body() corpo: unknown) {
    return this.criacoes.criarGif(quem(user), corpo);
  }

  /**
   * G3 — o vídeo pela IA: a imagem de partida, o texto do movimento e 4, 6 ou 8 s. Volta na hora
   * como "criando"; a lista mostra o vídeo quando o DMS Graph termina.
   */
  @Post('video')
  @HttpCode(200)
  criarVideo(@CurrentUser() user: AuthenticatedUser, @Body() corpo: unknown) {
    return this.criacoes.criarVideo(quem(user), corpo);
  }

  /**
   * G3 — o vídeo da loja. Multipart: o campo `dados` (o trecho, o encaixe e o formato em JSON) e o
   * arquivo no campo `video` (MP4, MOV ou WebM, até 12 MB — conferido de novo pelos bytes).
   */
  @Post('video-da-loja')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('video', {
      limits: {
        fileSize: VIDEO_DA_LOJA_MAX_BYTES,
        files: 1,
        fields: 1,
        fieldSize: 4 * 1024,
        parts: 2,
      },
    }),
  )
  ajustarVideoDaLoja(
    @CurrentUser() user: AuthenticatedUser,
    @Body('dados') dados: unknown,
    @UploadedFile() video?: ArquivoEnviado,
  ) {
    return this.criacoes.ajustarVideoDaLoja(quem(user), dados, video);
  }

  /** Descarta a criação: sai da lista e o arquivo é apagado (a linha fica como registro). */
  @Delete(':id')
  @HttpCode(200)
  descartar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.criacoes.descartar(quem(user), id);
  }
}

function quem(user: AuthenticatedUser): QuemCria {
  return { userId: user.userId, tenantId: user.tenantId };
}
