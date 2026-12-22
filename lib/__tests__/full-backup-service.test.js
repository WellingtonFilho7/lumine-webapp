const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  BACKUP_TABLES,
  createFullBackup,
  fetchAllRows,
  listStorageObjects,
  sha256,
} = require('../full-backup-service');
const {
  assertDestinoForaDoRepositorio,
  resolveBackupDir,
  writeFullBackup,
} = require('../full-backup-writer');
const { restoreFullBackup, verifyBackup, readBackup } = require('../full-restore-service');

// ---------------------------------------------------------------------------
// Cliente supabase falso. Reproduz o que importa para o backup: paginacao por
// range, contagem exata, listagem de storage nao recursiva e download.
// ---------------------------------------------------------------------------
function criarClienteFalso({ tabelas = {}, arquivos = {}, identidades = [], destino = null } = {}) {
  const inseridos = {};
  const enviados = [];
  const criados = [];

  const client = {
    from(tabela) {
      const linhas = (destino ? destino.tabelas[tabela] : tabelas[tabela]) || [];
      return {
        select(_cols, opcoes) {
          if (opcoes?.head && opcoes?.count === 'exact') {
            return Promise.resolve({ count: linhas.length, error: null });
          }
          return {
            range(inicio, fim) {
              return Promise.resolve({ data: linhas.slice(inicio, fim + 1), error: null });
            },
          };
        },
        insert(lote) {
          inseridos[tabela] = (inseridos[tabela] || []).concat(lote);
          if (destino) destino.tabelas[tabela] = (destino.tabelas[tabela] || []).concat(lote);
          return Promise.resolve({ error: null });
        },
      };
    },
    storage: {
      from(bucket) {
        return {
          list(prefixo) {
            const filhos = arquivos[bucket]?.[prefixo || ''] || [];
            return Promise.resolve({ data: filhos, error: null });
          },
          download(caminho) {
            const conteudo = arquivos[`${bucket}:conteudo`]?.[caminho];
            if (!conteudo) return Promise.resolve({ data: null, error: { message: 'nao encontrado' } });
            return Promise.resolve({
              data: { arrayBuffer: async () => conteudo.buffer.slice(conteudo.byteOffset, conteudo.byteOffset + conteudo.byteLength) },
              error: null,
            });
          },
          upload(caminho) {
            enviados.push(caminho);
            return Promise.resolve({ error: null });
          },
        };
      },
    },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: identidades }, error: null }),
        createUser: async u => {
          criados.push(u.id);
          return { error: null };
        },
      },
    },
  };

  return { client, inseridos, enviados, criados };
}

// ---------------------------------------------------------------------------

test('fetchAllRows pagina alem do limite e nao trunca', async () => {
  // 1200 linhas com pagina de 500: sem paginacao correta, o backup sairia
  // com 500 e pareceria completo.
  const linhas = Array.from({ length: 1200 }, (_, i) => ({ id: i }));
  const { client } = criarClienteFalso({ tabelas: { grande: linhas } });

  const obtidas = await fetchAllRows(client, 'grande', 500);

  assert.equal(obtidas.length, 1200);
  assert.equal(obtidas[0].id, 0);
  assert.equal(obtidas[1199].id, 1199);
});

test('listStorageObjects desce a arvore de pastas', async () => {
  // storage.list() nao e recursivo: uma arvore finance/2026/03/<id>/arquivo
  // so aparece se o codigo descer nivel a nivel.
  const { client } = criarClienteFalso({
    arquivos: {
      bucket: {
        '': [{ name: 'finance' }],
        finance: [{ name: '2026' }],
        'finance/2026': [{ name: '03' }],
        'finance/2026/03': [
          { name: 'recibo.pdf', id: 'a1', metadata: { size: 1024, mimetype: 'application/pdf' } },
        ],
      },
    },
  });

  const objetos = await listStorageObjects(client, 'bucket');

  assert.equal(objetos.length, 1);
  assert.equal(objetos[0].caminho, 'finance/2026/03/recibo.pdf');
  assert.equal(objetos[0].tamanho, 1024);
});

test('o backup marca divergencia quando a contagem muda durante a exportacao', async () => {
  const { client } = criarClienteFalso({ tabelas: { app_config: [{ id: 1 }] } });

  let chamadas = 0;
  const original = client.from.bind(client);
  client.from = tabela => {
    const alvo = original(tabela);
    if (tabela !== 'app_config') return alvo;
    return {
      ...alvo,
      select(cols, opcoes) {
        if (opcoes?.head) {
          chamadas += 1;
          // Simula uma escrita concorrente: a segunda contagem ja mudou.
          return Promise.resolve({ count: chamadas === 1 ? 1 : 2, error: null });
        }
        return alvo.select(cols, opcoes);
      },
    };
  };

  const backup = await createFullBackup({ supabase: client, tables: ['app_config'], buckets: [] });

  assert.equal(backup.manifesto.integro, false);
  assert.equal(backup.manifesto.divergencias.length, 1);
  assert.equal(backup.manifesto.divergencias[0].tabela, 'app_config');
});

test('o destino do backup e obrigatorio e nao pode ficar dentro do repositorio', () => {
  // O repositorio e publico: um padrao dentro dele convidaria a commitar
  // nome, telefone e endereco de crianca.
  assert.throws(
    () => resolveBackupDir({ cliOut: '', env: {}, generatedAt: '2026-12-22T00:00:00.000Z' }),
    /publico|LUMINE_BACKUP_DIR/i
  );

  assert.throws(
    () => assertDestinoForaDoRepositorio('/repo/backups', '/repo'),
    /dentro do repositorio/i
  );

  assert.doesNotThrow(() => assertDestinoForaDoRepositorio('/fora/backups', '/repo'));
});

test('verifyBackup detecta arquivo adulterado e contagem errada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumine-verify-'));
  fs.mkdirSync(path.join(dir, 'arquivos', 'b', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'arquivos', 'b', 'x', 'f.pdf'), Buffer.from('adulterado'));

  const resultado = verifyBackup({
    dados: {
      tabelas: { app_config: [{ id: 1 }] },
      arquivos: [{ bucket: 'b', caminho: 'x/f.pdf', sha256: sha256(Buffer.from('original')) }],
    },
    manifesto: { contagens: { app_config: 2 } },
    arquivosDir: path.join(dir, 'arquivos'),
  });

  assert.equal(resultado.integro, false);
  const tipos = resultado.problemas.map(p => p.tipo).sort();
  assert.deepEqual(tipos, ['contagem', 'sha256']);
});

test('ida e volta: backup, gravacao, verificacao e restauracao num destino vazio', async () => {
  const conteudo = Buffer.from('%PDF-1.4 comprovante de teste');

  const origem = criarClienteFalso({
    tabelas: {
      app_config: [{ id: 1, chave: 'x' }],
      responsaveis: [{ id: 'r1', nome: 'Responsavel Um' }],
      criancas: [{ id: 'c1', responsavel_id: 'r1', nome: 'Crianca Um' }],
      transacoes_financeiras: [{ id: 't1', valor: 100, comprovante_path: 'finance/f.pdf' }],
    },
    arquivos: {
      'finance-comprovantes': {
        '': [{ name: 'finance' }],
        finance: [{ name: 'f.pdf', id: 'o1', metadata: { size: conteudo.length, mimetype: 'application/pdf' } }],
      },
      'finance-comprovantes:conteudo': { 'finance/f.pdf': conteudo },
    },
    identidades: [{ id: 'u1', email: 'pessoa@exemplo.org', confirmadoEm: '2026-03-01T00:00:00Z' }],
  });

  const backup = await createFullBackup({ supabase: origem.client });
  assert.equal(backup.manifesto.integro, true);
  assert.equal(backup.manifesto.arquivos, 1);
  assert.equal(backup.manifesto.identidadesAuth, 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumine-roundtrip-'));
  const escrito = writeFullBackup({ backup, destino: path.join(dir, 'bkp') });
  assert.equal(escrito.arquivosGravados, 1);

  // O arquivo gravado bate com o sha256 registrado no manifesto.
  const lido = readBackup(escrito.destino);
  assert.equal(verifyBackup(lido).integro, true);

  // Destino vazio: a simulacao nao escreve nada.
  const vazio = criarClienteFalso({ destino: { tabelas: {} } });
  const simulacao = await restoreFullBackup({ destino: escrito.destino, supabase: vazio.client });
  assert.equal(simulacao.etapa, 'simulacao');
  assert.equal(simulacao.aplicado, false);
  assert.deepEqual(vazio.inseridos, {});
  assert.deepEqual(vazio.enviados, []);

  // Com --confirmar, aplica: identidades primeiro, depois as tabelas na ordem
  // de chave estrangeira, depois os arquivos.
  const alvo = criarClienteFalso({ destino: { tabelas: {} } });
  const aplicado = await restoreFullBackup({
    destino: escrito.destino,
    supabase: alvo.client,
    confirmar: true,
  });

  assert.equal(aplicado.etapa, 'aplicado');
  assert.deepEqual(alvo.criados, ['u1']);
  assert.equal(alvo.inseridos.responsaveis.length, 1);
  assert.equal(alvo.inseridos.criancas.length, 1);
  assert.deepEqual(alvo.enviados, ['finance/f.pdf']);

  // responsaveis precisa entrar antes de criancas, senao a FK quebra.
  const ordem = Object.keys(alvo.inseridos);
  assert.ok(
    ordem.indexOf('responsaveis') < ordem.indexOf('criancas'),
    'responsaveis deve ser inserida antes de criancas'
  );
});

test('a restauracao recusa um destino que ja tem dados, e nunca apaga', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumine-ocupado-'));
  const origem = criarClienteFalso({ tabelas: { app_config: [{ id: 1 }] } });
  const backup = await createFullBackup({ supabase: origem.client, buckets: [] });
  const escrito = writeFullBackup({ backup, destino: path.join(dir, 'bkp') });

  const ocupado = criarClienteFalso({ destino: { tabelas: { criancas: [{ id: 'ja-existe' }] } } });
  const resultado = await restoreFullBackup({
    destino: escrito.destino,
    supabase: ocupado.client,
    confirmar: true,
  });

  assert.equal(resultado.etapa, 'destino_ocupado');
  assert.equal(resultado.aplicado, false);
  assert.deepEqual(ocupado.inseridos, {}, 'nada pode ser escrito num destino ocupado');
  assert.match(resultado.aviso, /nunca apaga/i);
});

test('a lista de tabelas cobre o schema e e explicita', () => {
  // Se uma migracao criar tabela nova, este teste falha e obriga a decidir
  // conscientemente se ela entra no backup.
  assert.equal(BACKUP_TABLES.length, 12);
  for (const obrigatoria of [
    'criancas',
    'responsaveis',
    'matriculas',
    'transacoes_financeiras',
    'perfis_internos',
    'audit_logs',
    'app_children_store',
  ]) {
    assert.ok(BACKUP_TABLES.includes(obrigatoria), `${obrigatoria} precisa estar no backup`);
  }
});
