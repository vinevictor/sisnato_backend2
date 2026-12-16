import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export const PERFIS = ['ADM', 'CCA', 'GRT', 'CONST', 'USER', 'IMOB'];

// Texto vazio vira null (o form multipart sempre manda os campos)
const vazioParaNull = ({ value }: { value: any }) =>
  typeof value === 'string'
    ? value.trim() === ''
      ? null
      : value.trim()
    : value;

// Multipart manda "CCA,CONST"; JSON manda ["CCA","CONST"]
const paraLista = ({ value }: { value: any }) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return value;
};

const DATA = /^\d{4}-\d{2}-\d{2}$/;

export class CriarComunicadoDto {
  @ApiPropertyOptional({ example: 'Novidade no SisNato' })
  @IsOptional()
  @Transform(vazioParaNull)
  @IsString()
  @MaxLength(150)
  titulo?: string | null;

  @ApiPropertyOptional({ example: 'Agora a lista carrega conforme você rola.' })
  @IsOptional()
  @Transform(vazioParaNull)
  @IsString()
  @MaxLength(5000)
  descricao?: string | null;

  @ApiPropertyOptional({
    example: '2026-12-22',
    description: 'Aparece a partir deste dia (vazio = imediatamente)',
  })
  @IsOptional()
  @Transform(vazioParaNull)
  @Matches(DATA, { message: 'inicioEm deve estar no formato AAAA-MM-DD' })
  inicioEm?: string | null;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Aparece até este dia, inclusive (vazio = sem fim)',
  })
  @IsOptional()
  @Transform(vazioParaNull)
  @Matches(DATA, { message: 'fimEm deve estar no formato AAAA-MM-DD' })
  fimEm?: string | null;

  @ApiPropertyOptional({
    example: ['CCA', 'CONST'],
    description: 'Perfis que veem (vazio = todos)',
  })
  @IsOptional()
  @Transform(paraLista)
  @IsArray()
  @IsIn(PERFIS, { each: true, message: 'Perfil inválido' })
  perfis?: string[];
}

export class AtualizarComunicadoDto extends CriarComunicadoDto {
  @ApiPropertyOptional({ description: 'Desativado deixa de aparecer' })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;
}
