const test = require('node:test');
const assert = require('node:assert/strict');

const {
  approveInternalUserSchema,
  parseAdminPayloadOrThrow,
} = require('../internal-users-validation');

test('approve schema aplica papel padrão triagem', () => {
  const parsed = parseAdminPayloadOrThrow(approveInternalUserSchema, {
    email: 'professora@lumine.org',
  });

  assert.equal(parsed.email, 'professora@lumine.org');
  assert.equal(parsed.papel, 'triagem');
});

test('approve schema rejeita papel admin', () => {
  // Afirma o contrato do projeto (code + path), nao o texto da mensagem do
  // zod: a redacao dele muda entre versoes maiores e quebrava este teste sem
  // que o comportamento tivesse mudado.
  assert.throws(
    () => {
      parseAdminPayloadOrThrow(approveInternalUserSchema, {
        email: 'professora@lumine.org',
        papel: 'admin',
      });
    },
    error =>
      error.code === 'VALIDATION_ERROR' &&
      error.statusCode === 400 &&
      error.meta?.path?.includes('papel')
  );
});

test('approve schema rejeita email inválido', () => {
  assert.throws(() => {
    parseAdminPayloadOrThrow(approveInternalUserSchema, {
      email: 'sem-formato',
      papel: 'triagem',
    });
  }, /Email invalido|VALIDATION_ERROR|Payload invalido/i);
});
