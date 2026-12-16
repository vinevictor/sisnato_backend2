import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { S3Service } from 'src/s3/s3.service';
import {
  AtualizarComunicadoDto,
  CriarComunicadoDto,
} from './dto/comunicado.dto';

export const COMUNICADO_BUCKET = 'comunicado';
export const COMUNICADO_MAX_BYTES = 100 * 1024 * 1024;

const MIMES: Record<string, { tipo: 'IMAGEM' | 'VIDEO'; ext: string }> = {
  'image/jpeg': { tipo: 'IMAGEM', ext: 'jpg' },
  'image/png': { tipo: 'IMAGEM', ext: 'png' },
  'image/webp': { tipo: 'IMAGEM', ext: 'webp' },
  'image/gif': { tipo: 'IMAGEM', ext: 'gif' },
  'video/mp4': { tipo: 'VIDEO', ext: 'mp4' },
  'video/webm': { tipo: 'VIDEO', ext: 'webm' },
  'video/quicktime': { tipo: 'VIDEO', ext: 'mov' },
};

// Link assinado: vale o bastante para assistir o vídeo inteiro
const VALIDADE_LINK_SEG = 6 * 3600;

/** Hoje no fuso de Brasília, como data (para comparar com colunas date) */
const hojeBrasilia = () =>
  new Date(
    `${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}T00:00:00Z`,
  );

const paraData = (v?: string | null) =>
  v ? new Date(`${v}T00:00:00Z`) : v === null ? null : undefined;

/** Campos de agendamento e público, validando o período */
function agendaEPublico(
  dto: CriarComunicadoDto,
  atual?: { inicioEm: Date | null; fimEm: Date | null },
) {
  const inicioEm = paraData(dto.inicioEm);
  const fimEm = paraData(dto.fimEm);
  const inicio = inicioEm !== undefined ? inicioEm : (atual?.inicioEm ?? null);
  const fim = fimEm !== undefined ? fimEm : (atual?.fimEm ?? null);
  if (inicio && fim && fim < inicio) {
    throw new BadRequestException(
      'A data final não pode ser antes da data de início',
    );
  }
  return {
    ...(inicioEm !== undefined && { inicioEm }),
    ...(fimEm !== undefined && { fimEm }),
    ...(dto.perfis !== undefined && { perfis: [...new Set(dto.perfis)] }),
  };
}

@Injectable()
export class ComunicadoService implements OnModuleInit {
  private readonly logger = new Logger(ComunicadoService.name, {
    timestamp: true,
  });

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
  ) {}

  async onModuleInit() {
    await this.s3.garantirBucket(COMUNICADO_BUCKET);
  }

  private async comUrl<T extends { chave: string | null }>(c: T) {
    return {
      ...c,
      url: c.chave
        ? await this.s3.getSignedFileUrl(
            COMUNICADO_BUCKET,
            c.chave,
            VALIDADE_LINK_SEG,
          )
        : null,
    };
  }

  async criar(
    dto: CriarComunicadoDto,
    file: Express.Multer.File | undefined,
    usuarioId: number,
  ) {
    const agenda = agendaEPublico(dto);
    if (!file && !dto.titulo && !dto.descricao) {
      throw new BadRequestException(
        'Envie uma imagem, um vídeo ou ao menos um texto',
      );
    }

    let midia: {
      midiaTipo: string;
      bucket: string;
      chave: string;
      mime: string;
      tamanho: number;
    } | null = null;

    if (file) {
      const mime = file.mimetype.split(';')[0].trim().toLowerCase();
      const tipo = MIMES[mime];
      if (!tipo) {
        throw new BadRequestException(
          'Formato não aceito. Use JPG, PNG, WEBP, GIF, MP4, WEBM ou MOV',
        );
      }
      const chave = `${randomUUID()}.${tipo.ext}`;
      await this.s3.uploadFile(COMUNICADO_BUCKET, chave, mime, file.buffer);
      midia = {
        midiaTipo: tipo.tipo,
        bucket: COMUNICADO_BUCKET,
        chave,
        mime,
        tamanho: file.size,
      };
    }

    try {
      const criado = await this.prisma.comunicado.create({
        data: {
          titulo: dto.titulo ?? null,
          descricao: dto.descricao ?? null,
          criadoPorId: usuarioId,
          ...agenda,
          ...(midia ?? {}),
        },
      });
      return this.comUrl(criado);
    } catch (error) {
      // Não deixa arquivo órfão no MinIO
      if (midia) {
        await this.s3
          .deleteFile(COMUNICADO_BUCKET, midia.chave)
          .catch(() => undefined);
      }
      throw error;
    }
  }

  /** Lista do admin, com quantos usuários já marcaram como lido */
  async listar() {
    const lista = await this.prisma.comunicado.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { leituras: true } } },
    });
    return Promise.all(
      lista.map(async ({ _count, ...c }) => ({
        ...(await this.comUrl(c)),
        lidos: _count.leituras,
      })),
    );
  }

  async atualizar(id: number, dto: AtualizarComunicadoDto) {
    const atual = await this.existe(id);
    const atualizado = await this.prisma.comunicado.update({
      where: { id },
      data: {
        ...agendaEPublico(dto, atual),
        ...(dto.titulo !== undefined && { titulo: dto.titulo }),
        ...(dto.descricao !== undefined && { descricao: dto.descricao }),
        ...(dto.ativo !== undefined && { ativo: dto.ativo }),
      },
    });
    return this.comUrl(atualizado);
  }

  async remover(id: number) {
    const c = await this.existe(id);
    await this.prisma.comunicado.delete({ where: { id } });
    if (c.chave) {
      await this.s3.deleteFile(COMUNICADO_BUCKET, c.chave).catch((e) => {
        this.logger.warn(`Arquivo ${c.chave} não removido do MinIO: ${e}`);
      });
    }
    return { message: 'Comunicado excluído' };
  }

  /**
   * Ativos, dentro do período e para o perfil do usuário, que ele ainda
   * não marcou como lidos (do mais antigo ao mais novo).
   */
  async pendentes(usuarioId: number, hierarquia: string) {
    const hoje = hojeBrasilia();
    const lista = await this.prisma.comunicado.findMany({
      where: {
        ativo: true,
        leituras: { none: { userId: usuarioId } },
        AND: [
          { OR: [{ inicioEm: null }, { inicioEm: { lte: hoje } }] },
          { OR: [{ fimEm: null }, { fimEm: { gte: hoje } }] },
          {
            OR: [
              { perfis: { isEmpty: true } },
              { perfis: { has: hierarquia } },
            ],
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        titulo: true,
        descricao: true,
        midiaTipo: true,
        mime: true,
        chave: true,
        createdAt: true,
      },
    });
    return Promise.all(
      lista.map(async (c) => {
        const { chave, ...resto } = await this.comUrl(c);
        return resto;
      }),
    );
  }

  async marcarLido(id: number, usuarioId: number) {
    await this.existe(id);
    await this.prisma.comunicadoLeitura.upsert({
      where: { comunicadoId_userId: { comunicadoId: id, userId: usuarioId } },
      create: { comunicadoId: id, userId: usuarioId },
      update: {},
    });
    return { message: 'Marcado como lido' };
  }

  private async existe(id: number) {
    const c = await this.prisma.comunicado.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Comunicado não encontrado');
    return c;
  }
}
