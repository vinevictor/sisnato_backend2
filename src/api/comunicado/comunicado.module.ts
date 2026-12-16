import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { S3Module } from 'src/s3/s3.module';
import { ComunicadoController } from './comunicado.controller';
import { ComunicadoService } from './comunicado.service';

@Module({
  imports: [PrismaModule, S3Module],
  controllers: [ComunicadoController],
  providers: [ComunicadoService],
})
export class ComunicadoModule {}
