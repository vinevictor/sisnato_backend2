import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from 'src/auth/auth.guard';
import { COMUNICADO_MAX_BYTES, ComunicadoService } from './comunicado.service';
import {
  AtualizarComunicadoDto,
  CriarComunicadoDto,
} from './dto/comunicado.dto';

@Controller('comunicado')
@ApiTags('Comunicados')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class ComunicadoController {
  constructor(private readonly service: ComunicadoService) {}

  private exigirAdm(req: any) {
    if (req.user?.hierarquia !== 'ADM') {
      throw new ForbiddenException(
        'Somente administradores podem gerenciar comunicados',
      );
    }
  }

  @Get('pendentes')
  @ApiOperation({ summary: 'Comunicados ainda não lidos pelo usuário logado' })
  pendentes(@Req() req: any) {
    return this.service.pendentes(
      Number(req.user.id),
      String(req.user.hierarquia ?? ''),
    );
  }

  @Post(':id/lido')
  @ApiOperation({ summary: 'Marca o comunicado como lido (não mostra mais)' })
  marcarLido(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.marcarLido(id, Number(req.user.id));
  }

  @Get()
  @ApiOperation({ summary: 'Lista todos os comunicados (ADM)' })
  listar(@Req() req: any) {
    this.exigirAdm(req);
    return this.service.listar();
  }

  @Post()
  @ApiOperation({ summary: 'Cria comunicado com imagem/vídeo opcional (ADM)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: COMUNICADO_MAX_BYTES } }),
  )
  criar(
    @Req() req: any,
    @Body() dto: CriarComunicadoDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    this.exigirAdm(req);
    return this.service.criar(dto, file, Number(req.user.id));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edita texto ou ativa/desativa (ADM)' })
  atualizar(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AtualizarComunicadoDto,
  ) {
    this.exigirAdm(req);
    return this.service.atualizar(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Exclui comunicado e o arquivo (ADM)' })
  remover(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    this.exigirAdm(req);
    return this.service.remover(id);
  }
}
