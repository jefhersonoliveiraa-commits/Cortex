# Córtex

Editor de vídeo com IA, gratuito, feito a partir do [OpenReel](https://github.com/Augani/openreel-video) (licença MIT).
Roda no navegador (inclusive no celular Android) e publica no Cloudflare Pages.

## O que o Córtex adiciona ao OpenReel

| Recurso | Onde está |
|---|---|
| **Editar vídeo completo**: transcreve, corta pausas, “éé” e takes repetidos, coloca legenda e zoom, tudo em um passo que dá para desfazer | `apps/web/src/services/cortex/`, `apps/web/src/components/cortex/` |
| **Meu estilo**: ritmo dos cortes, visual da legenda, cor, zoom e anotações que a IA segue | `apps/web/src/services/cortex/style.ts` |
| Transcrição no Cloudflare Workers AI (Whisper), sem baixar modelo no celular | `apps/web/functions/api/transcribe.ts`, `apps/web/src/workers/cloud-transcribe.ts` |
| Chat “Córtex IA” gratuito (Gemini), com a chave guardada no Cloudflare | `apps/web/functions/api/ai/[[path]].ts` |
| Login único (um usuário e uma senha para o casal, sem cadastro) protegendo o site inteiro | `apps/web/functions/_middleware.ts`, `apps/web/functions-lib/cortex-login.ts` |
| Código de acesso opcional (alternativa ao login) | `apps/web/functions-lib/cortex-access.ts`, `apps/web/functions/api/acesso.ts` |
| Leitura do áudio em streaming (vídeos de 20 min sem estourar a memória do celular) | `apps/web/src/services/cortex/speech-audio.ts` |

Só o **áudio** sai do aparelho (em pedaços de 1 minuto). O vídeo nunca é enviado.

## Publicar (uma vez)

1. **Chave do Gemini (grátis):** crie em <https://aistudio.google.com/apikey>.
2. **Cloudflare:** em *My Profile → API Tokens → Create Token*, use o modelo *Edit Cloudflare Workers* ou dê a permissão *Cloudflare Pages: Edit*. Copie também o *Account ID* (página inicial do painel).
3. **GitHub:** no repositório, *Settings → Secrets and variables → Actions*, crie `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`. Em *Actions*, habilite os workflows do fork.
4. Faça merge na `main` (ou rode o workflow *Publicar Córtex no Cloudflare* manualmente). O site sai em `https://cortex.pages.dev` (ou um nome parecido, se este já existir).
5. **No Cloudflare:** *Workers & Pages → cortex → Settings → Variables and Secrets*, adicione:
   - `GEMINI_API_KEY` (secret): a chave do passo 1.
   - `CORTEX_ACCESS_CODE` (secret, opcional): uma senha qualquer. Se usar, abra uma vez no celular `https://SEU-SITE/api/acesso?codigo=SUA-SENHA`.
   - `GEMINI_MODEL` (opcional): troca o modelo sem mexer no código. Padrão `gemini-flash-latest`.
   - `INFERWAY_API_KEY` (secret, opcional): chave do [Inferway](https://inferway.ai). O Qwen grátis (1,5 milhão de tokens por dia) entra quando o Gemini principal falha, antes do Flash-Lite. Não coloque saldo na carteira do Inferway.
   - `CORTEX_LOGIN_USER` e `CORTEX_LOGIN_PASSWORD` (secrets): ligam a tela de login. Sem os dois, o site fica aberto.
     O acesso fica salvo no aparelho por 6 meses; trocar a senha desconecta todo mundo. Para sair: `/sair`.
6. Rode o deploy de novo para as variáveis valerem.

## Limites do plano gratuito

- **Transcrição:** Workers AI dá 10.000 “neurônios” por dia; o Whisper usa ~47 por minuto de áudio, ou seja, ~3h30 de áudio por dia. Zera às 21h (Brasília).
- **IA (Gemini):** plano gratuito com limite por minuto e por dia. Se estourar, a edição automática ainda corta pausas e vícios e avisa.
- No plano gratuito do Gemini o Google pode usar o texto enviado para melhorar os produtos dele. Só a transcrição vai para lá.

## Desenvolvimento

```bash
pnpm install
pnpm dev          # editor em http://localhost:5173
pnpm --filter @openreel/web exec vitest run src/services/cortex src/workers src/functions-cortex.test.ts
```

As funções do Cloudflare (`apps/web/functions`) só existem no site publicado. Para testar tudo junto localmente:
`cd apps/web && pnpm build && npx wrangler pages dev dist`.
