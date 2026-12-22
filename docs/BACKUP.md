# Backup e restauracao

O plano Supabase desta organizacao e o **free**, que **nao tem backup
automatico nem point-in-time recovery** -- esses recursos comecam no Pro. A
propria documentacao do Supabase recomenda que projetos no free exportem os
dados com regularidade e guardem copia fora da plataforma.

Enquanto o plano for free, **este script e o unico backup que existe.**

## O que entra

| Entra | O que e |
| --- | --- |
| 12 tabelas do schema `public` | cadastro, funil de matricula, financeiro, usuarios internos, auditoria, config |
| Identidades de `auth.users` | id e e-mail, para as chaves estrangeiras voltarem a fechar |
| Bucket `finance-comprovantes` | os arquivos de comprovante, baixados de verdade |

Fica de fora de proposito: `api_rate_limits`, que e estado efemero de
limitacao de taxa.

**Senhas nao entram, e nao ha como exporta-las.** Depois de uma restauracao,
cada pessoa precisa redefinir a propria senha antes de conseguir entrar.

## Configuracao

Credenciais em `.env.ops.local` na raiz (o arquivo e ignorado pelo git):

```
SUPABASE_URL=https://<projeto>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<chave service_role>
LUMINE_BACKUP_DIR=/caminho/fora/do/repositorio
```

`LUMINE_BACKUP_DIR` **nao tem padrao**, e o script recusa rodar sem ele. O
motivo e simples: este repositorio e **publico**, e o backup contem nome,
telefone e endereco de crianca e responsavel. O script tambem recusa
qualquer destino que fique dentro da arvore do repositorio.

## Fazer o backup

```bash
npm run backup:full
# ou, apontando o destino na hora:
node scripts/backup-full.js --out /algum/lugar/fora
```

Sai um diretorio `lumine-backup-<data>_<hora>/` com:

- `dados.json` -- as tabelas e as identidades
- `manifesto.json` -- contagem por tabela, sha256 por arquivo, divergencias
- `arquivos/<bucket>/...` -- os comprovantes

O script conta cada tabela **antes e depois** de exportar. Se os numeros
nao baterem, houve escrita durante o backup: ele termina com codigo 2 e
`integro: false`. Nesse caso, rode de novo com o sistema parado.

## Restaurar -- e por que testar antes

**Backup que nunca foi restaurado e hipotese, nao backup.** Teste pelo menos
uma vez, num projeto Supabase separado, antes de precisar de verdade.

Por padrao o restore **simula**: le o backup, confere todos os sha256, olha
o destino e imprime o plano, sem escrever nada.

```bash
npm run restore:full -- --from /caminho/lumine-backup-20261222_143000
```

Para aplicar:

```bash
node scripts/restore-full.js --from <dir> --confirmar
```

Protecoes embutidas:

- **Verifica antes de tocar no banco.** Contagem divergente ou sha256 que nao
  bate aborta sem escrever nada.
- **Recusa destino que ja tem dados.** Esta ferramenta nunca apaga: restaure
  num projeto vazio. `--forcar` insere por cima, e pode colidir com chave
  primaria.
- **Respeita a ordem das chaves estrangeiras**: identidades de auth primeiro,
  depois `responsaveis`, `criancas` e o que depende delas.

## Teste de restauracao, passo a passo

1. Crie um projeto Supabase novo, so para o teste.
2. Aplique as migracoes de `db/migrations/` nele, na ordem.
3. Aponte `.env.ops.local` para esse projeto.
4. Rode a simulacao e confira se o plano bate com o `manifesto.json`.
5. Rode com `--confirmar`.
6. Confira as contagens no projeto de teste contra o manifesto.
7. Abra o sistema apontando para o projeto de teste e veja se as 21 criancas
   e os lancamentos aparecem, e se um comprovante abre.
8. Apague o projeto de teste.

So depois do passo 7 da para dizer que existe backup.

## Com que frequencia

Enquanto nao estiver em uso diario, uma vez por semana basta. Quando o
instituto comecar a usar todo dia, uma vez por semana deixa de bastar: ou a
rotina vira diaria, ou o plano sobe para o Pro, que faz backup diario sozinho
e nao depende de ninguem lembrar.
