const fs = require('node:fs');
const path = require('node:path');

const { getSupabaseAdmin } = require('./supabase');
const { BACKUP_TABLES, countRows, sha256 } = require('./full-backup-service');

const BATCH_SIZE = 200;

function readBackup(destino) {
  const dadosPath = path.join(destino, 'dados.json');
  const manifestoPath = path.join(destino, 'manifesto.json');

  if (!fs.existsSync(dadosPath) || !fs.existsSync(manifestoPath)) {
    throw new Error(`Backup invalido em ${destino}: falta dados.json ou manifesto.json`);
  }

  return {
    dados: JSON.parse(fs.readFileSync(dadosPath, 'utf8')),
    manifesto: JSON.parse(fs.readFileSync(manifestoPath, 'utf8')),
    arquivosDir: path.join(destino, 'arquivos'),
  };
}

// Confere o backup contra o proprio manifesto ANTES de tocar no banco: linhas
// por tabela e sha256 de cada arquivo. Um backup corrompido que so se revela
// no meio de uma restauracao e pior que nenhum backup.
function verifyBackup({ dados, manifesto, arquivosDir }) {
  const problemas = [];

  for (const [tabela, esperado] of Object.entries(manifesto.contagens || {})) {
    const encontrado = Array.isArray(dados.tabelas?.[tabela]) ? dados.tabelas[tabela].length : null;
    if (encontrado !== esperado) {
      problemas.push({ tipo: 'contagem', tabela, esperado, encontrado });
    }
  }

  for (const arquivo of dados.arquivos || []) {
    if (!arquivo.sha256) continue;

    const caminhoLocal = path.join(arquivosDir, arquivo.bucket, arquivo.caminho);
    if (!fs.existsSync(caminhoLocal)) {
      problemas.push({ tipo: 'arquivo_ausente', caminho: arquivo.caminho });
      continue;
    }

    const encontrado = sha256(fs.readFileSync(caminhoLocal));
    if (encontrado !== arquivo.sha256) {
      problemas.push({ tipo: 'sha256', caminho: arquivo.caminho, esperado: arquivo.sha256, encontrado });
    }
  }

  return { integro: problemas.length === 0, problemas };
}

async function inspectTarget(supabase, tables = BACKUP_TABLES) {
  const ocupadas = [];

  for (const table of tables) {
    const total = await countRows(supabase, table);
    if (total > 0) ocupadas.push({ tabela: table, linhas: total });
  }

  return ocupadas;
}

async function insertInBatches(supabase, table, rows) {
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const lote = rows.slice(i, i + BATCH_SIZE);
    const { error } = await supabase.from(table).insert(lote);

    if (error) {
      throw new Error(`Falha ao inserir em ${table} (lote ${i / BATCH_SIZE + 1}): ${error.message}`);
    }
  }

  return rows.length;
}

// Recria as identidades de auth com o MESMO id, para que as chaves
// estrangeiras do schema public voltem a fechar. Senha nao viaja em backup
// nenhum: depois da restauracao, cada pessoa precisa redefinir a dela.
async function restoreAuthIdentities(supabase, identidades) {
  const criadas = [];
  const jaExistiam = [];

  for (const identidade of identidades) {
    const { error } = await supabase.auth.admin.createUser({
      id: identidade.id,
      email: identidade.email || undefined,
      email_confirm: Boolean(identidade.confirmadoEm),
    });

    if (!error) {
      criadas.push(identidade.id);
      continue;
    }

    if (/already|exist|registered/i.test(error.message || '')) {
      jaExistiam.push(identidade.id);
      continue;
    }

    throw new Error(`Falha ao recriar identidade ${identidade.id}: ${error.message}`);
  }

  return { criadas: criadas.length, jaExistiam: jaExistiam.length };
}

async function restoreStorage(supabase, { dados, arquivosDir }) {
  let enviados = 0;

  for (const arquivo of dados.arquivos || []) {
    const caminhoLocal = path.join(arquivosDir, arquivo.bucket, arquivo.caminho);
    if (!fs.existsSync(caminhoLocal)) continue;

    const { error } = await supabase.storage
      .from(arquivo.bucket)
      .upload(arquivo.caminho, fs.readFileSync(caminhoLocal), {
        contentType: arquivo.mime || 'application/octet-stream',
        upsert: false,
      });

    if (error && !/exists/i.test(error.message || '')) {
      throw new Error(`Falha ao enviar ${arquivo.caminho}: ${error.message}`);
    }

    if (!error) enviados += 1;
  }

  return enviados;
}

async function restoreFullBackup({
  destino,
  supabase = getSupabaseAdmin(),
  confirmar = false,
  forcar = false,
}) {
  const backup = readBackup(destino);
  const verificacao = verifyBackup(backup);

  if (!verificacao.integro) {
    return { etapa: 'verificacao', aplicado: false, verificacao };
  }

  const ocupadas = await inspectTarget(supabase);

  if (ocupadas.length > 0 && !forcar) {
    return {
      etapa: 'destino_ocupado',
      aplicado: false,
      verificacao,
      ocupadas,
      aviso:
        'O destino ja tem dados. Esta ferramenta nunca apaga nada: restaure num projeto vazio, ' +
        'ou passe --forcar para inserir por cima (pode colidir com chave primaria).',
    };
  }

  const plano = {
    identidadesAuth: (backup.dados.identidadesAuth || []).length,
    tabelas: Object.fromEntries(
      BACKUP_TABLES.map(t => [t, (backup.dados.tabelas?.[t] || []).length]).filter(([, n]) => n > 0)
    ),
    arquivos: (backup.dados.arquivos || []).length,
  };

  if (!confirmar) {
    return { etapa: 'simulacao', aplicado: false, verificacao, ocupadas, plano };
  }

  const auth = await restoreAuthIdentities(supabase, backup.dados.identidadesAuth || []);

  const inseridas = {};
  for (const table of BACKUP_TABLES) {
    const rows = backup.dados.tabelas?.[table] || [];
    if (rows.length > 0) inseridas[table] = await insertInBatches(supabase, table, rows);
  }

  const arquivosEnviados = await restoreStorage(supabase, backup);

  return { etapa: 'aplicado', aplicado: true, verificacao, auth, inseridas, arquivosEnviados, plano };
}

module.exports = {
  inspectTarget,
  insertInBatches,
  readBackup,
  restoreAuthIdentities,
  restoreFullBackup,
  restoreStorage,
  verifyBackup,
};
