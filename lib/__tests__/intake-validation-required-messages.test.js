const test = require('node:test');
const assert = require('node:assert/strict');

const { preCadastroSchema } = require('../intake-validation');

// Por que este arquivo existe:
// as mensagens de campo obrigatorio eram declaradas com a opcao
// `required_error` do zod 3. Na migracao para o zod 4 essa opcao passou a ser
// IGNORADA EM SILENCIO -- o schema seguia rejeitando, mas a mensagem em
// portugues era trocada por "Invalid input: expected string, received
// undefined", sem nenhum teste falhar. A opcao correta no zod 4 e `error`.
// Estes testes travam as mensagens para que a proxima troca de versao do zod
// nao as apague de novo sem aviso.

function issuesPorCampo(payload) {
  const resultado = preCadastroSchema.safeParse(payload);
  assert.equal(resultado.success, false, 'payload vazio deveria ser rejeitado');

  return new Map(
    resultado.error.issues.map(issue => [issue.path.join('.'), issue.message])
  );
}

test('pre-cadastro devolve as mensagens de obrigatoriedade em portugues', () => {
  const porCampo = issuesPorCampo({});

  for (const campo of [
    'nomeCrianca',
    'nomeResponsavel',
    'telefonePrincipal',
    'bairro',
    'escola',
  ]) {
    assert.equal(
      porCampo.get(campo),
      `${campo} e obrigatorio`,
      `mensagem de ${campo} deixou de ser a customizada`
    );
  }
});

test('nenhuma mensagem de obrigatoriedade vaza texto padrao do zod', () => {
  const porCampo = issuesPorCampo({});

  for (const campo of [
    'nomeCrianca',
    'nomeResponsavel',
    'telefonePrincipal',
    'bairro',
    'escola',
  ]) {
    assert.doesNotMatch(
      porCampo.get(campo) || '',
      /Invalid input|expected string|received undefined/i,
      `${campo} voltou a mostrar a mensagem padrao do zod`
    );
  }
});

// Lacuna conhecida, anterior a migracao: estes dois campos nunca tiveram
// mensagem customizada e exibem o texto padrao do zod, em ingles. O teste
// registra o estado atual; se um dia receberem mensagem propria, ele falha e
// obriga a atualizar a lista acima.
test('campos ainda sem mensagem customizada seguem com o texto padrao', () => {
  const porCampo = issuesPorCampo({});

  assert.match(porCampo.get('dataNascimento') || '', /Invalid input/i);
  assert.match(porCampo.get('turnoEscolar') || '', /Invalid option/i);
});
