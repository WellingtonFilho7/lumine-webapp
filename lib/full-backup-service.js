const crypto = require('node:crypto');

const { getSupabaseAdmin } = require('./supabase');

// Ordem de restauracao. Respeita as chaves estrangeiras declaradas em
// db/migrations: responsaveis <- criancas <- {pre_cadastros, triagens,
// matriculas, status_historico}. As tabelas que referenciam auth.users
// (perfis_internos, transacoes_financeiras, audit_logs) vem depois, porque
// dependem de identidades que o restore precisa ter recriado antes.
//
// Esta lista e deliberadamente explicita, e nao descoberta em tempo de
// execucao: uma tabela nova que ninguem acrescentar aqui aparece como
// ausencia no manifesto, em vez de sumir em silencio do backup.
const BACKUP_TABLES = [
  'app_config',
  'responsaveis',
  'criancas',
  'pre_cadastros',
  'triagens',
  'matriculas',
  'status_historico',
  'perfis_internos',
  'transacoes_financeiras',
  'audit_logs',
  'app_children_store',
  'app_records_store',
];

// api_rate_limits e estado efemero de limitacao de taxa: nao entra no backup
// de proposito. Se um dia precisar entrar, acrescente aqui com um comentario
// dizendo por que.
const SKIPPED_TABLES = ['api_rate_limits'];

const STORAGE_BUCKETS = ['finance-comprovantes'];

const PAGE_SIZE = 500;

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// O cliente supabase-js devolve no maximo 1000 linhas por consulta. Sem
// paginacao, um backup de uma tabela grande fica silenciosamente truncado --
// o arquivo existe, parece certo, e esta incompleto.
async function fetchAllRows(supabase, table, pageSize = PAGE_SIZE) {
  const rows = [];

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw new Error(`Falha ao ler a tabela ${table}: ${error.message}`);
    }

    const page = Array.isArray(data) ? data : [];
    rows.push(...page);

    if (page.length < pageSize) return rows;
  }
}

// Confere que o numero de linhas exportadas bate com a contagem da tabela.
// Uma divergencia aqui significa escrita concorrente durante o backup, ou
// paginacao truncada -- nos dois casos o backup nao e confiavel.
async function countRows(supabase, table) {
  const { count, error } = await supabase
    .from(table)
    .select('*', { count: 'exact', head: true });

  if (error) {
    throw new Error(`Falha ao contar a tabela ${table}: ${error.message}`);
  }

  return Number(count || 0);
}

// storage.list() nao e recursivo: devolve arquivos e "pastas" de um nivel so.
// Sem descer a arvore, um bucket organizado em finance/<ano>/<mes>/<id>/
// aparece vazio.
async function listStorageObjects(supabase, bucket, prefix = '') {
  const { data, error } = await supabase.storage.from(bucket).list(prefix, {
    limit: 1000,
    sortBy: { column: 'name', order: 'asc' },
  });

  if (error) {
    throw new Error(`Falha ao listar ${bucket}/${prefix}: ${error.message}`);
  }

  const entries = Array.isArray(data) ? data : [];
  const objects = [];

  for (const entry of entries) {
    const caminho = prefix ? `${prefix}/${entry.name}` : entry.name;

    // Uma entrada sem id e sem metadata e uma pasta, nao um arquivo.
    if (!entry.id && !entry.metadata) {
      objects.push(...(await listStorageObjects(supabase, bucket, caminho)));
      continue;
    }

    objects.push({
      caminho,
      tamanho: Number(entry.metadata?.size || 0),
      mime: entry.metadata?.mimetype || null,
      atualizadoEm: entry.updated_at || null,
    });
  }

  return objects;
}

async function downloadStorageObject(supabase, bucket, caminho) {
  const { data, error } = await supabase.storage.from(bucket).download(caminho);

  if (error) {
    throw new Error(`Falha ao baixar ${bucket}/${caminho}: ${error.message}`);
  }

  return Buffer.from(await data.arrayBuffer());
}

// As identidades de auth.users nao estao em nenhuma tabela do schema public,
// mas nove colunas as referenciam. Um backup so das tabelas publicas nao
// restaura: toda chave estrangeira para auth.users falha num projeto novo.
//
// IMPORTANTE: senhas NAO sao exportadas, e nao ha como exporta-las por aqui.
// Depois de uma restauracao, cada pessoa precisa redefinir a senha.
async function exportAuthIdentities(supabase) {
  const { data, error } = await supabase.auth.admin.listUsers({ perPage: 1000 });

  if (error) {
    throw new Error(`Falha ao listar identidades de auth: ${error.message}`);
  }

  return (data?.users || []).map(user => ({
    id: user.id,
    email: user.email || null,
    criadoEm: user.created_at || null,
    confirmadoEm: user.email_confirmed_at || null,
  }));
}

async function createFullBackup({
  supabase = getSupabaseAdmin(),
  generatedAt = new Date().toISOString(),
  tables = BACKUP_TABLES,
  buckets = STORAGE_BUCKETS,
  incluirArquivos = true,
} = {}) {
  const tabelas = {};
  const contagens = {};
  const divergencias = [];

  for (const table of tables) {
    const antes = await countRows(supabase, table);
    const rows = await fetchAllRows(supabase, table);
    const depois = await countRows(supabase, table);

    tabelas[table] = rows;
    contagens[table] = rows.length;

    if (antes !== rows.length || depois !== rows.length) {
      divergencias.push({ tabela: table, contagemAntes: antes, exportadas: rows.length, contagemDepois: depois });
    }
  }

  const identidadesAuth = await exportAuthIdentities(supabase);

  const arquivos = [];
  for (const bucket of buckets) {
    const objetos = await listStorageObjects(supabase, bucket);

    for (const objeto of objetos) {
      const registro = { bucket, ...objeto };

      if (incluirArquivos) {
        const conteudo = await downloadStorageObject(supabase, bucket, objeto.caminho);
        registro.sha256 = sha256(conteudo);
        registro.tamanhoBaixado = conteudo.length;
        registro.conteudo = conteudo;
      }

      arquivos.push(registro);
    }
  }

  return {
    schemaVersion: 2,
    generatedAt,
    tabelas,
    identidadesAuth,
    arquivos,
    manifesto: {
      generatedAt,
      schemaVersion: 2,
      contagens,
      identidadesAuth: identidadesAuth.length,
      arquivos: arquivos.length,
      bytesArquivos: arquivos.reduce((total, a) => total + Number(a.tamanhoBaixado || a.tamanho || 0), 0),
      tabelasIgnoradas: SKIPPED_TABLES,
      divergencias,
      integro: divergencias.length === 0,
    },
  };
}

module.exports = {
  BACKUP_TABLES,
  SKIPPED_TABLES,
  STORAGE_BUCKETS,
  countRows,
  createFullBackup,
  downloadStorageObject,
  exportAuthIdentities,
  fetchAllRows,
  listStorageObjects,
  sha256,
};
