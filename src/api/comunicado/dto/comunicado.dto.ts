import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

// Texto vazio vira null (o form multipart sempre manda os campos)
const vazioParaNull = ({ value }: { value: any }) =>
  typeof value === 'string' && value.trim() === ''
    ? null
    : (value?.trim?.() ?? value);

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
}

export class AtualizarComunicadoDto extends CriarComunicadoDto {
  @ApiPropertyOptional({ description: 'Desativado deixa de aparecer' })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;
}
