const { getDefaultOpsEnvPath, loadOpsEnvFile } = require('./lib/ops-backup-config');

function parseArgs(argv) {
  const args = { out: '', config: '', semArquivos: false };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--sem-arquivos') {
      args.semArquivos = true;
      continue;
    }
    if (token === '--out' || token === '--config') {
      const chave = token === '--out' ? 'out' : 'config';
      args[chave] = argv[index + 1] || '';
      index += 1;
    }
  }

  return args;
}

function hydrateProcessEnv(envValues) {
  Object.entries(envValues).forEach(([key, value]) => {
    if ((process.env[key] || '') === '' && value) process.env[key] = value;
  });
}

async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));
  const configPath = cliArgs.config || getDefaultOpsEnvPath();
  const fileEnv = loadOpsEnvFile(configPath);
  const mergedEnv = { ...fileEnv, ...process.env };

  if (!mergedEnv.SUPABASE_URL || !mergedEnv.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente ou em .env.ops.local');
  }

  hydrateProcessEnv({
    SUPABASE_URL: mergedEnv.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: mergedEnv.SUPABASE_SERVICE_ROLE_KEY,
  });

  const { createFullBackup } = require('../lib/full-backup-service');
  const {
    assertDestinoForaDoRepositorio,
    resolveBackupDir,
    writeFullBackup,
  } = require('../lib/full-backup-writer');

  const generatedAt = new Date().toISOString();
  const destino = resolveBackupDir({ cliOut: cliArgs.out, env: mergedEnv, generatedAt });
  assertDestinoForaDoRepositorio(destino);

  const backup = await createFullBackup({ generatedAt, incluirArquivos: !cliArgs.semArquivos });
  const resultado = writeFullBackup({ backup, destino });

  process.stdout.write(
    `${JSON.stringify(
      {
        success: backup.manifesto.integro,
        destino: resultado.destino,
        arquivosGravados: resultado.arquivosGravados,
        ...backup.manifesto,
      },
      null,
      2
    )}\n`
  );

  if (!backup.manifesto.integro) {
    process.stderr.write(
      'ATENCAO: a contagem de linhas mudou durante o backup. Veja "divergencias" acima. ' +
        'Rode de novo com o sistema parado antes de confiar neste arquivo.\n'
    );
    process.exit(2);
  }
}

main().catch(error => {
  process.stderr.write(`${error?.message || String(error)}\n`);
  process.exit(1);
});
