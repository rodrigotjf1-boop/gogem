import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MidiaService } from '../midia/midia.service';
import { TenantContext } from '../tenant/tenant-context';
import {
  DONO_DO_APARELHO,
  lerManifestoDoApk,
  PACOTE_DO_TOTEM,
  type ManifestoDoApk,
} from './apk-manifesto';
import { MudarReleaseDto } from './dto/mudar-release.dto';
import { PublicarReleaseDto } from './dto/publicar-release.dto';
import { PublicarWindowsDto } from './dto/publicar-windows.dto';

/** Arquivo enviado (subset do Multer — evita @types/multer). */
export interface ApkEnviado {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

const MAX_APK = 150 * 1024 * 1024; // 150 MB
const MAX_WIN = 300 * 1024 * 1024; // 300 MB (pasta Release + DLLs)

/** Todo arquivo .apk/.zip começa com a assinatura "PK" (0x50 0x4B). */
function ehZip(buf: Buffer): boolean {
  return buf[0] === 0x50 && buf[1] === 0x4b;
}

/** O APK é mesmo a versão que o formulário diz, e um que os totens conseguem instalar? */
function conferirApk(apk: Buffer, dto: PublicarReleaseDto): void {
  let m: ManifestoDoApk;
  try {
    m = lerManifestoDoApk(apk);
  } catch (e) {
    throw new BadRequestException(
      `Não consegui ler este APK: ${(e as Error).message}. Baixe o arquivo de novo.`,
    );
  }
  if (m.pacote !== PACOTE_DO_TOTEM) {
    throw new BadRequestException(
      `Este APK é de outro app (${m.pacote}), não o do totem.`,
    );
  }
  if (
    m.versionCode !== dto.versionCode ||
    m.versionName !== dto.versionName.trim()
  ) {
    throw new BadRequestException(
      `O APK é a versão ${m.versionName} (code ${m.versionCode}), e o formulário diz ${dto.versionName} (code ${dto.versionCode}).`,
    );
  }
  if (!m.receptores.includes(DONO_DO_APARELHO)) {
    throw new BadRequestException(
      'Este APK não é o dos totens da loja: é o de teste, o da Google Play ou um anterior ao 0.6.14. Publique o arquivo "gogem-totem-apk-producao" do GitHub Actions.',
    );
  }
}

/**
 * KioskReleaseService — releases do APK do totem (auto-update). GLOBAL: o modelo
 * KioskRelease NÃO é tenant-scoped (não está em TENANT_SCOPED_MODELS), então as
 * queries rodam sem contexto de tenant — o APK é o mesmo para todas as lojas.
 */
@Injectable()
export class KioskReleaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly midia: MidiaService,
  ) {}

  /** Manifesto que o totem consome: a release ATIVA de maior versionCode. */
  async latest() {
    const r = await this.prisma.kioskRelease.findFirst({
      where: { ativo: true },
      orderBy: { versionCode: 'desc' },
    });
    if (!r) return null;
    return {
      versionCode: r.versionCode,
      versionName: r.versionName,
      apkUrl: r.apkUrl,
      sha256: r.sha256,
      notas: r.notas,
      obrigatorio: r.obrigatorio,
    };
  }

  /** Histórico de releases (mais nova primeiro) — para o painel do DMS. */
  async lista() {
    return this.prisma.kioskRelease.findMany({
      orderBy: { versionCode: 'desc' },
    });
  }

  /**
   * Publica (ou re-publica) uma release: sobe o APK no storage, calcula o sha256
   * e grava/atualiza a linha por `versionCode`, deixando-a ativa.
   */
  async publicar(dto: PublicarReleaseDto, apk?: ApkEnviado) {
    if (!apk) throw new BadRequestException('Envie o APK no campo "apk".');
    if (apk.size > MAX_APK) {
      throw new BadRequestException('APK muito grande (máximo 150 MB).');
    }
    // APK é um ZIP: começa com a assinatura "PK" (0x50 0x4B).
    if (!(apk.buffer[0] === 0x50 && apk.buffer[1] === 0x4b)) {
      throw new BadRequestException('Arquivo não parece um APK (.apk) válido.');
    }
    conferirApk(apk.buffer, dto);

    const sha256 = createHash('sha256').update(apk.buffer).digest('hex');
    const key = `kiosk/releases/${dto.versionCode}-${randomUUID()}.apk`;
    const apkUrl = await this.midia.uploadBinario(
      key,
      apk.buffer,
      'application/vnd.android.package-archive',
    );

    const release = await this.prisma.kioskRelease.upsert({
      where: { versionCode: dto.versionCode },
      create: {
        versionCode: dto.versionCode,
        versionName: dto.versionName,
        apkUrl,
        sha256,
        notas: dto.notas ?? null,
        obrigatorio: dto.obrigatorio ?? false,
        ativo: true,
      },
      update: {
        versionName: dto.versionName,
        apkUrl,
        sha256,
        notas: dto.notas ?? null,
        obrigatorio: dto.obrigatorio ?? false,
        ativo: true,
      },
    });
    // A mesma versão com outro arquivo: o totem em que o anterior não entrou volta a tentar.
    await TenantContext.runAsSystem(async () => {
      await this.prisma.atualizacaoTotem.updateMany({
        where: { versionCode: dto.versionCode, situacao: 'falhou' },
        data: { situacao: 'esperando', tentativas: 0 },
      });
    });
    return release;
  }

  /**
   * Pausa ou retoma uma versão (`ativo`), ou a libera para todos os totens sem esperar a primeira
   * venda (`obrigatorio`).
   */
  async mudar(versionCode: number, dto: MudarReleaseDto) {
    const { count } = await this.prisma.kioskRelease.updateMany({
      where: { versionCode },
      data: { ativo: dto.ativo, obrigatorio: dto.obrigatorio },
    });
    if (count === 0) throw new NotFoundException('Versão não encontrada.');
    return this.prisma.kioskRelease.findUnique({ where: { versionCode } });
  }

  // ── Windows (só download; sem auto-update) ─────────────────────────────────

  /** Builds Windows (mais novo primeiro) — para o painel da Distribuição. */
  async listaWindows() {
    return this.prisma.windowsBuild.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Publica (ou re-publica por `versao`) um build Windows (.zip). */
  async publicarWindows(dto: PublicarWindowsDto, build?: ApkEnviado) {
    if (!build) throw new BadRequestException('Envie o .zip no campo "build".');
    if (build.size > MAX_WIN) {
      throw new BadRequestException('Build muito grande (máximo 300 MB).');
    }
    if (!ehZip(build.buffer)) {
      throw new BadRequestException('Arquivo não parece um .zip válido.');
    }
    const sha256 = createHash('sha256').update(build.buffer).digest('hex');
    const key = `kiosk/windows/${dto.versao}-${randomUUID()}.zip`;
    const url = await this.midia.uploadBinario(
      key,
      build.buffer,
      'application/zip',
    );

    return this.prisma.windowsBuild.upsert({
      where: { versao: dto.versao },
      create: {
        versao: dto.versao,
        url,
        sha256,
        notas: dto.notas ?? null,
        ativo: true,
      },
      update: { url, sha256, notas: dto.notas ?? null, ativo: true },
    });
  }
}
