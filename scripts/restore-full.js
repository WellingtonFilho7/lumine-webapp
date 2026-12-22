const { getDefaultOpsEnvPath, loadOpsEnvFile } = require('./lib/ops-backup-config');

function parseArgs(argv) {
  const args = { from: '', config: '', confirmar: false, forcar: false };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--confirmar') {
      args.confirmar = true;
      continue;
    }
    if (token === '--forcar') {
      args.forcar = true;
      continue;
    }
    if (token === '--from' || token === '--config') {
      const chave = token === '--from' ? 'from' : 'config';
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

  if (!cliArgs.from) {
    throw new Error('Informe o backup a restaurar com --from <diretorio>');
  }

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

  const { restoreFullBackup } = require('../lib/full-restore-service');
  const resultado = await restoreFullBackup({
    destino: cliArgs.from,
    confirmar: cliArgs.confirmar,
    forcar: cliArgs.forcar,
  });

  process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);

  if (resultado.etapa === 'simulacao') {
    process.stderr.write(
      '\nIsto foi uma SIMULACAO. Nada foi escrito. Para aplicar de verdade, repita com --confirmar.\n' +
        'Restaure primeiro num projeto Supabase de teste, nunca direto em producao.\n'
    );
  }

  if (resultado.etapa === 'aplicado') {
    process.stderr.write(
      '\nRestauracao aplicada. ATENCAO: senhas nao viajam em backup. Cada pessoa precisa\n' +
        'redefinir a senha antes de conseguir entrar.\n'
    );
  }

  if (!resultado.aplicado && resultado.etapa !== 'simulacao') process.exit(2);
}

main().catch(error => {
  process.stderr.write(`${error?.message || String(error)}\n`);
  process.exit(1);
});
