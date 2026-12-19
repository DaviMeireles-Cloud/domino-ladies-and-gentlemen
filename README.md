# Dominó - Ladies and Gentlemen

Dominó online em duplas, com as regras de Manaus e uma mesa 3D realista. Acesso só por convite e no máximo 6 mesas ao mesmo tempo.

## Estrutura

| Pasta | O que tem |
|---|---|
| `packages/rules` | Motor de regras em TypeScript, puro e determinístico: partida de 200 pontos, contagem múltipla escolha, galo, carroças, garagem, jogo fechado e tempo de 12 s. O mesmo código roda no servidor (árbitro) e no navegador (pré-visualização). |
| `supabase/migrations` | Banco de dados: tabelas, segurança por linha (RLS), convites, painel de administração e o teto de 6 mesas travado no servidor. |
| `supabase/tests` | Teste da migração num Postgres local (PGlite), sem precisar de conta. |
| `apps/mesa` | Mesa jogável vista de cima (mecânica do Dominó Manauara), ligada ao motor de regras, contra 3 robôs. `npm run build -w @domino/mesa` gera um HTML único. |
| `apps/poc-mesa-3d` | Primeira prova de conceito em 3D (reprovada, guardada só como histórico). |
| `apps/web` | Aplicativo (PWA) — começa na Fase 06. |
| `docs` | Documentação técnica. A versão oficial fica no Project "DESENVOLVEDOR". |

## Como testar

Requer Node 20 ou mais recente.

```bash
npm install
npm test            # motor de regras + banco
npm run typecheck
```

## Regras de segurança do repositório

- Nenhuma senha, chave ou token entra no código; tudo fica em variáveis de ambiente (`.env*` está no `.gitignore`).
- A chave `service_role` do Supabase nunca vai para o front-end.
- Ambientes de teste e produção ficam em projetos separados.

## Custo

Zero. Cloudflare Pages Free, Supabase Free, GitHub Free, Sentry Developer e Gmail como SMTP. Os limites estão em `devops/PROVIDERS.md` no Project.
