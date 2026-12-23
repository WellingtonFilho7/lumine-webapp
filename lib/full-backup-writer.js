const fs = require('node:fs');
const path = require('node:path');

function formatTimestampForDirname(isoTimestamp) {
  return String(isoTimestamp)
    .replace(/[-:]/g, '')
    .replace('T', '_')
    .replace(/\.\d{3}Z$/, '')
    .replace(/Z$/, '');
}

function buildBackupDirPath({ generatedAt, outDir }) {
  return path.join(outDir, `lumine-backup-${formatTimestampForDirname(generatedAt)}`);
}

// Resolve para onde o backup vai. Nao ha padrao dentro do repositorio de
// proposito: o repositorio e PUBLICO, e o backup carrega nome, telefone e
// endereco de crianca e responsavel. Sem destino configurado, o script
// recusa em vez de escrever num lugar que alguem possa commitar sem querer.
function resolveBackupDir({ cliOut, env, generatedAt }) {
  const destinoBase = cliOut || env.LUMINE_BACKUP_DIR || '';

  if (!destinoBase) {
    throw new Error(
      'Defina o destino do backup com --out <diretorio> ou a variavel LUMINE_BACKUP_DIR. ' +
        'Nao ha padrao porque este repositorio e publico e o backup contem dados pessoais de criancas.'
    );
  }

  if (cliOut) return cliOut;
  return buildBackupDirPath({ generatedAt, outDir: destinoBase });
}

function assertDestinoForaDoRepositorio(destino, repoRoot = process.cwd()) {
  const absolutoDestino = path.resolve(destino);
  const absolutoRepo = path.resolve(repoRoot);

  if (absolutoDestino === absolutoRepo || absolutoDestino.startsWith(`${absolutoRepo}${path.sep}`)) {
    throw new Error(
      `Destino recusado: ${absolutoDestino} fica dentro do repositorio, que e publico. ` +
        'Escolha um diretorio fora dele.'
    );
  }
}

function writeFullBackup({ backup, destino }) {
  fs.mkdirSync(destino, { recursive: true });

  const dadosPath = path.join(destino, 'dados.json');
  const manifestoPath = path.join(destino, 'manifesto.json');
  const arquivosDir = path.join(destino, 'arquivos');

  const dados = {
    schemaVersion: backup.schemaVersion,
    generatedAt: backup.generatedAt,
    tabelas: backup.tabelas,
    identidadesAuth: backup.identidadesAuth,
    arquivos: backup.arquivos.map(({ conteudo, ...resto }) => resto),
  };

  fs.writeFileSync(dadosPath, `${JSON.stringify(dados, null, 2)}\n`, 'utf8');
  fs.writeFileSync(manifestoPath, `${JSON.stringify(backup.manifesto, null, 2)}\n`, 'utf8');

  let gravados = 0;
  for (const arquivo of backup.arquivos) {
    if (!arquivo.conteudo) continue;

    const alvo = path.join(arquivosDir, arquivo.bucket, arquivo.caminho);
    fs.mkdirSync(path.dirname(alvo), { recursive: true });
    fs.writeFileSync(alvo, arquivo.conteudo);
    gravados += 1;
  }

  return { destino, dadosPath, manifestoPath, arquivosDir, arquivosGravados: gravados };
}

module.exports = {
  assertDestinoForaDoRepositorio,
  buildBackupDirPath,
  formatTimestampForDirname,
  resolveBackupDir,
  writeFullBackup,
};
