/**
 * Confere os dígitos verificadores do CPF. O banco (EFI) recusa o PIX com
 * CPF inválido, então validamos antes para devolver uma mensagem clara.
 */
export function cpfValido(cpf?: string | null): boolean {
  const d = (cpf ?? '').replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (tamanho: number) => {
    let soma = 0;
    for (let i = 0; i < tamanho; i++) soma += Number(d[i]) * (tamanho + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}

export const MSG_CPF_INVALIDO =
  'CPF inválido. Confira os números no documento do cliente.';
