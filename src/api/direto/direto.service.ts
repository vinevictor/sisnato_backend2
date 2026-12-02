import { HttpException, Injectable, Logger } from '@nestjs/common';

import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'crypto';
import { plainToClass } from 'class-transformer';
import { UserPayload } from 'src/auth/entities/user.entity';
import { ErrorEntity } from 'src/entities/error.entity';
import { ErrorService } from 'src/error/error.service';
import { LogService } from 'src/log/log.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { FcwebProvider } from 'src/sequelize/providers/fcweb';
import { UpdateFcwebDto } from '../solicitacao/dto/update-fcweb.dto';
import { FcwebEntity } from '../solicitacao/entities/fcweb.entity';
import { SolicitacaoAllEntity } from '../solicitacao/entities/solicitacao.propety.entity';
import { CreateDiretoDto } from './dto/create-direto.dto';
import { CreateLinkDto } from './dto/create-link.dto';
import { filterDiretoDto } from './dto/filter-solicitacao.dto';
import { UpdateDiretoDto } from './dto/update-direto.dto';
import { Direto } from './entities/direto.entity';
import { ErrorDiretoEntity } from './entities/erro.direto.entity';
import { UserFinanceirasEntity } from './entities/user-financeiras.entity';
import { GenerateCnabDto } from './dto/generate-cnad.dto';
import { CadastroClienteCcaDto } from './dto/cadastro-cliente-cca.dto';
import { PixService } from '../pix/pix.service';
import { gerarDiretoLinkToken } from './direto-link-token';
import { Prisma } from '@prisma/client'; // ADICIONADO PARA ACESSAR A TIPAGEM GLOBAL DO PRISMA

// Cobrança do link do cliente: 24h (o padrão do PIX é 30 min)
export const PIX_EXPIRACAO_SEGUNDOS = 86400;

export interface DecodedCnabData {
  cca: number;
  empreendimento: number;
  corretorId: number;
}

// Tipo para o parâmetro da nossa função unificada
type ProcessarCnabParams =
  | { operation: 'generate'; payload: GenerateCnabDto }
  | { operation: 'parse'; payload: { hash: string } };

import { cpfValido, MSG_CPF_INVALIDO } from '../pix/cpf.util';
@Injectable()
export class DiretoService {
  constructor(
    private readonly prismaService: PrismaService,
    private Log: LogService,
    private jwtService: JwtService,
    private fcwebProvider: FcwebProvider,
    private LogError: ErrorService,
    private pixService: PixService,
  ) {}
  private readonly logger = new Logger(DiretoService.name, {
    timestamp: true,
  });

  async create(createClienteDto: CreateDiretoDto) {
    try {
      const { token, valor, ...rest } = createClienteDto;
      const { data } = await this.getInfosToken(token);
      const { financeira, empreendimento, corretorId } = data;
      const financeiraId = financeira.id;
      const empreendimentoId = empreendimento;
      rest.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

      const check = await this.prismaService.solicitacao.findFirst({
        where: {
          cpf: rest.cpf,
          direto: true,
          OR: [
            {
              andamento: {
                notIn: ['EMITIDO', 'APROVADO', 'REVOGADO'],
              },
            },
            {
              ativo: true,
            },
          ],
        },
      });
      if (check) {
        const retorno: ErrorDiretoEntity = {
          message: 'Cpf ja cadastrado',
        };
        throw new HttpException(retorno, 400);
      }

      const req = await this.prismaService.solicitacao.create({
        data: {
          ...rest,
          financeiro: {
            connect: {
              id: financeiraId,
            },
          },
          empreendimento: {
            connect: {
              id: empreendimentoId,
            },
          },
          corretor: {
            connect: {
              id: corretorId,
            },
          },
          direto: true,
          valorcd: valor,
        },
      });
      return req;
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async findAll(pagina: number, limite: number, filtro: any, UserData: any) {
    try {
      const { nome, id, andamento, empreendimento, financeiro, pg_andamento } =
        filtro;
      const PaginaAtual = pagina || 1;
      const Limite = !!andamento ? 50 : limite ? limite : 20;
      const Offset = (PaginaAtual - 1) * Limite;
      const EmpId = UserData?.empreendimento || [];
      const FinId = UserData?.Financeira || [];

      const FilterWhere = {
        direto: true,
        ...(UserData?.hierarquia !== 'ADM' && {
          empreendimento: { id: { in: EmpId } },
          financeiro: { id: { in: FinId } },
          ativo: true,
          distrato: false,
        }),
        ...(nome && { nome: { contains: nome } }),
        ...(id && { id: +id }),
        ...(andamento && {
          andamento: andamento === 'VAZIO' ? null : andamento,
        }),
        ...(empreendimento && { empreendimento: { id: +empreendimento } }),
        ...(financeiro && { financeiro: { id: +financeiro } }),

        ...(pg_andamento && {
          ...(pg_andamento === 'DEVOLUCAO'
            ? { conf_devolucao: true }
            : {
                conf_devolucao: false,
                pg_andamento: {
                  equals: pg_andamento,
                  mode: 'insensitive' as Prisma.QueryMode,
                },
              }),
        }),
      };

      const count = await this.prismaService.solicitacao.count({
        where: FilterWhere,
      });

      const select = {
        id: true,
        nome: true,
        cpf: true,
        email: true,
        andamento: true,
        alerts: true,
        distrato: true,
        dt_agendamento: true,
        hr_agendamento: true,
        dt_aprovacao: true,
        hr_aprovacao: true,
        type_validacao: true,
        alertanow: true,
        pg_andamento: true,
        pg_date: true,
        pg_status: true,
        pixCopiaECola: true,
        imagemQrcode: true,
        txid: true,
        gov: true, // Garante que a propriedade gov seja enviada ao frontend
        conf_devolucao: true, // Garante que conf_devolucao seja enviada ao frontend
        corretor: { select: { id: true, nome: true } },
        construtora: { select: { id: true, fantasia: true } },
        empreendimento: { select: { id: true, nome: true, cidade: true } },
        financeiro: { select: { id: true, fantasia: true } },
        id_fcw: true,
        statusAtendimento: true,
        ativo: true,
        pause: true,
        tags: true,
        createdAt: true,
      };

      let req = await this.prismaService.solicitacao.findMany({
        where: FilterWhere,
        orderBy: { createdAt: 'desc' },
        select,
        skip: Offset,
        take: Limite,
      });

      const updatedReq = JSON.parse(JSON.stringify(req));

      const updatePromises = updatedReq.map(
        async (item: any, index: string | number) => {
          if (item.andamento !== 'EMITIDO') {
            try {
              const ficha = item.id_fcw
                ? await this.GetFcweb(item.id_fcw)
                : await this.GetFcwebExist(item.cpf);

              if (ficha && ficha.andamento) {
                const formatTimeString = (timeString: any) => {
                  if (!timeString) return null;
                  if (
                    timeString instanceof Date &&
                    !isNaN(timeString.getTime())
                  )
                    return timeString;
                  if (
                    typeof timeString === 'string' &&
                    timeString.includes(':')
                  ) {
                    const today = new Date();
                    const [hours, minutes, seconds] = timeString
                      .split(':')
                      .map(Number);
                    if (
                      !isNaN(hours) &&
                      !isNaN(minutes) &&
                      (!seconds || !isNaN(seconds))
                    ) {
                      today.setHours(hours, minutes, seconds || 0, 0);
                      return today;
                    }
                  }
                  return null;
                };

                const formatDateString = (dateString: any) => {
                  if (!dateString) return null;
                  if (
                    dateString instanceof Date &&
                    !isNaN(dateString.getTime())
                  )
                    return dateString;
                  const parsedDate = new Date(dateString);
                  if (isNaN(parsedDate.getTime())) return null;
                  return parsedDate;
                };

                await this.prismaService.solicitacao.update({
                  where: { id: item.id },
                  data: {
                    ...(ficha.nome && { nome: ficha.nome }),
                    ...(ficha.id && { id_fcw: ficha.id }),
                    ...(ficha.andamento && { andamento: ficha.andamento }),
                    dt_agendamento: formatDateString(ficha.dt_agenda),
                    hr_agendamento: formatTimeString(ficha.hr_agenda),
                    dt_aprovacao: formatDateString(ficha.dt_aprovacao),
                    hr_aprovacao: formatTimeString(ficha.hr_aprovacao),
                  },
                });

                updatedReq[index] = {
                  ...item,
                  andamento: ficha.andamento,
                  dt_agendamento: formatDateString(ficha.dt_agenda),
                  hr_agendamento: formatTimeString(ficha.hr_agenda),
                  dt_aprovacao: formatDateString(ficha.dt_aprovacao),
                  hr_aprovacao: formatTimeString(ficha.hr_aprovacao),
                };
              }
            } catch (error) {
              this.LogError.Post(JSON.stringify(error, null, 2));
              console.error(`Error updating item ${item.id}:`, error);
            }
          }
          return item;
        },
      );

      await Promise.all(updatePromises);
      return plainToClass(SolicitacaoAllEntity, {
        total: count,
        data: updatedReq,
        pagina: PaginaAtual,
        limite: Limite,
      });
    } catch (error) {
      this.LogError.Post(JSON.stringify(error, null, 2));
      const retorno: ErrorEntity = { message: error.message };
      throw new HttpException(retorno, 400);
    }
  }

  async findOne(id: number) {
    try {
      const request = await this.prismaService.solicitacao.findUnique({
        where: {
          id: id,
          direto: true,
        },
      });
      if (!request) {
        const retorno: ErrorDiretoEntity = {
          message: 'Erro ao buscar Cliente',
        };
        throw new HttpException(retorno, 400);
      }
      return plainToClass(Direto, request);
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async update(id: number, updateDiretoDto: UpdateDiretoDto, User: any) {
    try {
      const {
        corretorId,
        construtoraId,
        empreendimentoId,
        financeiroId,
        financeiro,
        ...rest
      } = updateDiretoDto;
      rest.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const request = await this.prismaService.solicitacao.update({
        where: {
          id: id,
          direto: true,
        },
        data: {
          ...rest,
          ...((financeiro || financeiroId) && {
            financeiro: {
              connect: { id: financeiro || financeiroId },
            },
          }),
          ...(corretorId && {
            corretor: { connect: { id: corretorId } },
          }),
          ...(construtoraId && {
            construtora: { connect: { id: construtoraId } },
          }),
          ...(empreendimentoId && {
            empreendimento: { connect: { id: empreendimentoId } },
          }),
        },
      });
      if (!request) {
        const retorno: ErrorDiretoEntity = {
          message: 'Erro ao atualizar Cliente',
        };
        throw new HttpException(retorno, 400);
      }
      await this.Log.Post({
        User: User.id,
        EffectId: id,
        Rota: 'Direto',
        Descricao: `O Usuário ${User.id}-${User.nome} atualizou a Solicitacao Direto ID: ${id} - ${new Date().toLocaleDateString('pt-BR')} as ${new Date().toLocaleTimeString('pt-BR')}`,
      });

      return plainToClass(Direto, request);
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async updateSolicitacao(id: number, updateDiretoDto: UpdateDiretoDto) {
    try {
      const {
        corretorId,
        construtoraId,
        empreendimentoId,
        financeiroId,
        financeiro,
        ...rest
      } = updateDiretoDto;
      const request = await this.prismaService.solicitacao.update({
        where: {
          id: id,
          direto: true,
        },
        data: {
          ...rest,
        },
      });
      if (!request) {
        const retorno: ErrorDiretoEntity = {
          message: 'Erro ao atualizar Cliente',
        };
        throw new HttpException(retorno, 400);
      }
      const user = await this.prismaService.user.findUnique({
        where: {
          id: request.corretorId,
        },
      });
      await this.Log.Post({
        User: user.id,
        EffectId: id,
        Rota: 'Direto',
        Descricao: `O Usuário ${user.id}-${user.nome} atualizou a Solicitacao Direto ID: ${id}, via natoDireto - ${new Date().toLocaleDateString('pt-BR')} as ${new Date().toLocaleTimeString('pt-BR')}`,
      });

      return plainToClass(Direto, request);
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async remove(id: number, User: any) {
    try {
      const request = await this.prismaService.solicitacao.update({
        where: {
          id: id,
          direto: true,
        },
        data: {
          ativo: false,
        },
      });
      if (!request) {
        const retorno: ErrorDiretoEntity = {
          message: 'Erro ao desativar Cliente',
        };
        throw new HttpException(retorno, 400);
      }

      await this.Log.Post({
        User: User.id,
        EffectId: id,
        Rota: 'Direto',
        Descricao: `O Usuário ${User.id}-${User.nome} desativou a Solicitacao Direto ID: ${id} - ${new Date().toLocaleDateString('pt-BR')} as ${new Date().toLocaleTimeString('pt-BR')}`,
      });

      return plainToClass(Direto, request);
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async getFinanceirosDoUsuario(user: UserPayload) {
    try {
      if (!user.id) {
        throw new HttpException(
          'Usuário não encontrado, ou não possui id',
          400,
        );
      }

      // SE FOR ADM: Retorna todas as financeiras que aceitam venda direta
      if (user.hierarquia === 'ADM') {
        const todasFinanceiras = await this.prismaService.financeiro.findMany({
          where: { direto: true },
          select: { id: true, fantasia: true },
        });
        return todasFinanceiras.map((item) => new UserFinanceirasEntity(item));
      }

      // SE NÃO FOR ADM: Mantém a sua regra original de filtro por usuário
      const usuarioComFinanceiros = await this.prismaService.user.findUnique({
        where: { id: user.id },
        select: {
          financeiros: {
            where: { financeiro: { direto: true } },
            select: {
              financeiro: { select: { id: true, fantasia: true } },
            },
          },
        },
      });

      if (!usuarioComFinanceiros) {
        throw new HttpException(
          { message: 'Usuário não possui liberação para trabalhar' },
          400,
        );
      }

      return usuarioComFinanceiros.financeiros.map(
        (item) => new UserFinanceirasEntity(item.financeiro),
      );
    } catch (error) {
      this.logger.error(error, 'Erro ao buscar Financeiros do Usuário');
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async obterConfiguracoesVenda(user: UserPayload) {
    try {
      if (user.hierarquia === 'ADM') {
        const empreendimentos =
          await this.prismaService.empreendimento.findMany({
            where: { direto: true },
            select: {
              id: true,
              nome: true,
            },
          });

        const financeiras = await this.prismaService.financeiro.findMany({
          where: { direto: true },
          select: { id: true, fantasia: true },
        });

        return empreendimentos.map((emp) => ({
          id: emp.id,
          nome: emp.nome,
          financeiras: financeiras,
        }));
      }

      const usuarioDados = await this.prismaService.user.findUnique({
        where: { id: user.id },
        select: {
          empreendimentos: {
            where: { empreendimento: { direto: true } },
            select: {
              empreendimento: {
                select: {
                  id: true,
                  nome: true,
                },
              },
            },
          },
          financeiros: {
            where: { financeiro: { direto: true } },
            select: {
              financeiro: { select: { id: true, fantasia: true } },
            },
          },
        },
      });

      const financeirasDoUsuario =
        usuarioDados?.financeiros.map((f) => f.financeiro) || [];

      return (
        usuarioDados?.empreendimentos.map((e) => ({
          id: e.empreendimento.id,
          nome: e.empreendimento.nome,
          financeiras: financeirasDoUsuario,
        })) || []
      );
    } catch (error) {
      throw new HttpException(
        error.message || 'Erro ao mapear combinações',
        400,
      );
    }
  }

  async GetFcweb(id: number): Promise<{
    id: number;
    andamento: string;
    dt_agenda: Date;
    hr_agenda: string;
    dt_aprovacao: Date;
    hr_aprovacao: string;
    nome?: string;
  } | null> {
    try {
      const fcweb = await this.fcwebProvider.findByIdMin(id);
      if (!fcweb) {
        this.logger.warn(`Registro Fcweb com ID ${id} não encontrado`);
        return null;
      }
      return fcweb;
    } catch (error) {
      this.logger.error(`Erro ao buscar Fcweb com ID ${id}:`, error);
      return null;
    }
  }

  async GetFcwebExist(cpf: string): Promise<{
    id: number;
    andamento: string;
    dt_agenda: Date;
    hr_agenda: string;
    dt_aprovacao: Date;
    hr_aprovacao: string;
    nome: string;
  } | null> {
    if (!cpf) {
      this.logger.warn('CPF não fornecido para busca no Fcweb');
      return null;
    }

    try {
      const fcweb = await this.fcwebProvider.findByCpf(cpf);
      if (!fcweb) {
        return null;
      }
      return fcweb;
    } catch (error) {
      this.logger.error(`Erro ao buscar Fcweb com CPF ${cpf}:`, error);
      return null;
    }
  }

  async GetFcwebAtt(
    id: number,
    data: UpdateFcwebDto,
    user: UserPayload,
  ): Promise<FcwebEntity | null> {
    try {
      // Atualiza a solicitação no banco de dados
      const solicitacaoAtualizada = await this.prismaService.solicitacao.update(
        {
          where: { id },
          data: { ...data },
        },
      );

      // Registra a ação no log
      await this.Log.Post({
        User: user.id,
        EffectId: id,
        Rota: 'solicitacao',
        Descricao: `O Usuário ${user.id}-${user.nome} criou um FiCha FCWEB para a Solicitacao ${id} - ${new Date().toLocaleDateString('pt-BR')} as ${new Date().toLocaleTimeString('pt-BR')}`,
      });

      // Busca os dados completos da ficha FCWEB
      const fichaFcweb = await this.fcwebProvider.findByIdMin(id);

      if (!fichaFcweb) {
        throw new Error('Ficha FCWEB não encontrada');
      }

      // Mapeia os dados para o formato FcwebEntity
      return {
        id: fichaFcweb.id,
        andamento: fichaFcweb.andamento || '',
        dt_agenda: fichaFcweb.dt_agenda,
        hr_agenda: fichaFcweb.hr_agenda,
        dt_aprovacao: fichaFcweb.dt_aprovacao,
        hr_aprovacao: fichaFcweb.hr_aprovacao,
      };
    } catch (error) {
      this.LogError.Post(JSON.stringify(error, null, 2));
      this.logger.error(
        'Erro ao buscar fcweb:',
        JSON.stringify(error, null, 2),
      );
      return null;
    }
  }

  async checkCpf(cpf: string) {
    try {
      const request = await this.prismaService.solicitacao.findFirst({
        where: {
          cpf: {
            contains: cpf,
          },
          direto: true,
          OR: [
            {
              andamento: {
                notIn: ['EMITIDO', 'APROVADO', 'REVOGADO'],
              },
            },
            {
              andamento: {
                equals: null,
              },
            },
          ],
        },
      });

      return !!request;
    } catch (error) {
      console.log(error);
      return false;
    }
  }

  async checkPagamentoCpf(cpf: string) {
    try {
      const request = await this.prismaService.solicitacao.findFirst({
        where: {
          cpf: {
            contains: cpf,
          },
          direto: true,
          OR: [
            {
              andamento: {
                notIn: ['EMITIDO', 'APROVADO', 'REVOGADO'],
              },
            },
            {
              andamento: {
                equals: null,
              },
            },
          ],
        },
        select: {
          id: true,
          nome: true,
          cpf: true,
          email: true,
          telefone: true,
          andamento: true,
          empreendimentoId: true,
          financeiroId: true,
          construtoraId: true,
          corretor: {
            select: {
              id: true,
              nome: true,
            },
          },
          pg_andamento: true,
          pg_date: true,
          pg_status: true,
          valorcd: true,
        },
      });

      return request;
    } catch (error) {
      console.log(error);
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async checkFinanceira(id: number) {
    try {
      const request = await this.prismaService.financeiro.findFirst({
        where: {
          id: id,
        },
        select: {
          id: true,
          fantasia: true,
          valor_cert: true,
          direto: true,
        },
      });
      if (!request) {
        throw new Error('Financeira não encontrada');
      }
      return request;
    } catch (error) {
      this.logger.error(error, 'Erro ao buscar Financeiros do Usuário');
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async atualizarCliente(txid: string, data: any) {
    try {
      const request = await this.prismaService.solicitacao.findFirst({
        where: {
          txid: txid,
          direto: true,
        },
      });
      if (!request) {
        throw new Error('Solicitação não encontrada');
      }
      const update = await this.prismaService.solicitacao.update({
        where: {
          id: request.id,
        },
        data: {
          pg_andamento: data.pg_andamento,
        },
      });
      return update;
    } catch (error) {
      this.logger.error(error, 'Erro ao buscar Solicitação do Usuário');
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async createLink(data: CreateLinkDto, User: UserPayload) {
    try {
      const { baseUrl, financeiroId, empreendimentoId } = data;
      const financeira = await this.checkFinanceira(financeiroId);
      if (!financeira.direto) {
        throw new Error('Financeira não habilitada para Direto');
      }
      const token = (await this.processar({
        operation: 'generate',
        payload: {
          cca: financeiroId,
          empreendimento: empreendimentoId,
          corretorId: User.id,
        },
      })) as string;
      const link = `${baseUrl}?id=${token}`;

      return { message: 'Link criado com sucesso', link };
    } catch (error) {
      this.logger.error(error, 'Erro ao buscar Solicitação do Usuário');
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  /**
   * CCA cadastra o cliente e gera a cobrança PIX; retorna o link único
   * e criptografado (solicitacaoId + CPF + txid) para enviar ao cliente.
   */
  async cadastrarClienteComCobranca(
    data: CadastroClienteCcaDto,
    User: UserPayload,
  ) {
    try {
      const { baseUrl, financeiroId, empreendimentoId, ...cliente } = data;
      const cpf = cliente.cpf.replace(/\D/g, '');
      if (!cpfValido(cpf)) {
        throw new HttpException({ message: MSG_CPF_INVALIDO }, 400);
      }

      const financeira = await this.checkFinanceira(financeiroId);
      if (!financeira.direto) {
        throw new Error('Financeira não habilitada para Direto');
      }
      const empreendimento = await this.prismaService.empreendimento.findFirst({
        where: { id: empreendimentoId, direto: true },
      });
      if (!empreendimento) {
        throw new Error(
          'Empreendimento nao encontrado ou nao habilitado para Direto',
        );
      }

      const valor =
        empreendimento.valor_cert && empreendimento.valor_cert > 0
          ? empreendimento.valor_cert
          : financeira.valor_cert;
      if (!valor || valor <= 0) {
        throw new Error('Valor do certificado não configurado');
      }

      const duplicado = await this.prismaService.solicitacao.findFirst({
        where: {
          cpf: { contains: cpf },
          direto: true,
          OR: [
            { andamento: { notIn: ['EMITIDO', 'APROVADO', 'REVOGADO'] } },
            { ativo: true },
          ],
        },
      });
      if (duplicado) {
        throw new Error('Cpf ja cadastrado');
      }

      const nome = cliente.nome
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const pix = await this.pixService.create(
        { cpf, nome, valor: valor.toFixed(2) },
        PIX_EXPIRACAO_SEGUNDOS,
      );

      const solicitacao = await this.prismaService.solicitacao.create({
        data: {
          nome,
          cpf,
          email: cliente.email,
          telefone: cliente.telefone,
          dt_nascimento: cliente.dt_nascimento,
          financeiro: { connect: { id: financeira.id } },
          empreendimento: { connect: { id: empreendimento.id } },
          corretor: { connect: { id: User.id } },
          direto: true,
          valorcd: valor,
          txid: pix.txid,
          pixCopiaECola: pix.pixCopiaECola,
          imagemQrcode: pix.imagemQrcode,
        },
      });

      const token = gerarDiretoLinkToken({
        solicitacaoId: solicitacao.id,
        cpf,
        cobrancaId: pix.txid,
      });
      const link = `${baseUrl.replace(/\/+$/, '')}/${token}`;

      return {
        message: 'Cliente cadastrado e cobrança gerada com sucesso',
        link,
        solicitacaoId: solicitacao.id,
      };
    } catch (error) {
      this.logger.error(error, 'Erro ao cadastrar cliente com cobrança');
      if (error instanceof HttpException) throw error;
      const retorno: ErrorDiretoEntity = {
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  async getInfosToken(token: string) {
    try {
      const data = (await this.processar({
        operation: 'parse',
        payload: { hash: token },
      })) as DecodedCnabData;

      const financeira = await this.checkFinanceira(data.cca);

      const empreendimento = await this.prismaService.empreendimento.findFirst({
        where: {
          id: data.empreendimento,
          direto: true,
        },
      });

      if (!empreendimento) {
        throw new Error(
          'Empreendimento nao encontrado ou nao habilitado para Direto',
        );
      }

      const valorFinal =
        empreendimento.valor_cert && empreendimento.valor_cert > 0
          ? empreendimento.valor_cert
          : financeira.valor_cert;

      if (!financeira.direto) {
        throw new Error('Financeira não habilitada para Direto');
      }

      return {
        success: true,
        message: 'token decodificado com sucesso',
        data: {
          financeira: financeira,
          empreendimento: data.empreendimento,
          corretorId: data.corretorId,
          valor_cert: valorFinal,
        },
      };
    } catch (error) {
      const retorno = {
        success: false,
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
        data: null,
      };
      throw new HttpException(retorno, 500);
    }
  }

  // --- MÉTODOS DO SISTEMA DE LINKS DE TOKEN CNAB RESTAURADOS ---
  async processar(
    params: ProcessarCnabParams,
  ): Promise<string | DecodedCnabData> {
    try {
      if (params.operation === 'generate') {
        return this.gerarRegistroCnab(params.payload);
      }

      if (params.operation === 'parse') {
        return this.interpretarRegistroCnab(params.payload.hash);
      }
    } catch (error) {
      this.logger.error(error, 'Erro ao processar token CNAB');
      const retorno = {
        success: false,
        message: error.message ? error.message : 'ERRO DESCONHECIDO',
      };
      throw new HttpException(retorno, 400);
    }
  }

  private gerarRegistroCnab(data: GenerateCnabDto): string {
    const ccaStr = data.cca.toString().padStart(8, '0');
    const empreendimentoStr = data.empreendimento.toString().padStart(8, '0');
    const corretorIdStr = data.corretorId.toString().padStart(9, '0');

    const registroSimples = `${ccaStr}${empreendimentoStr}${corretorIdStr}`;

    return registroSimples;
  }

  private interpretarRegistroCnab(hash: string): DecodedCnabData {
    if (!hash || hash.length !== 25) {
      throw new HttpException('ID inválido ou malformado.', 400);
    }

    try {
      const ccaStr = hash.substring(0, 8);
      const empreendimentoStr = hash.substring(8, 16);
      const corretorIdStr = hash.substring(16, 25);

      const cca = parseInt(ccaStr, 10);
      const empreendimento = parseInt(empreendimentoStr, 10);
      const corretorId = parseInt(corretorIdStr, 10);

      if (isNaN(cca) || isNaN(empreendimento) || isNaN(corretorId)) {
        throw new Error('O ID inválido ou malformado.');
      }

      return { cca, empreendimento, corretorId };
    } catch (error) {
      throw new HttpException('ID inválido ou malformado.', 400);
    }
  }
}
