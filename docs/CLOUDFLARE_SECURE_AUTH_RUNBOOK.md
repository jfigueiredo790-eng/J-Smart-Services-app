# Guia Operacional — Autenticação Segura Cloudflare Worker + Firebase (J Smart Services Angola)

**Domínio oficial:** `https://jsmartservices.com`  
**Projeto Firebase:** `tuned-xray-hxctm`  
**Base de dados Firestore nomeada:** `ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e`  
**Worker Cloudflare:** `jsmartservices`

---

## 1. Conta de Serviço Google Cloud (Privilégio Mínimo Estrito)

1. No Google Cloud Console (projeto `tuned-xray-hxctm`), crie uma conta de serviço dedicada, por exemplo:
   `jsmart-auth-worker@tuned-xray-hxctm.iam.gserviceaccount.com`
2. Atribua **EXCLUSIVAMENTE** a função:
   - `roles/datastore.viewer` (*Cloud Datastore Viewer* — leitura apenas).
   - **Nota transparente sobre o alcance IAM:** No Google Cloud IAM não existe permissão nativa por coleção individual do Firestore; `roles/datastore.viewer` concede acesso só de leitura à base de dados / projeto Firestore. Se desejar restringir ao máximo o recurso, aplique uma **IAM Condition** ao binding para limitar à base de dados nomeada:
     ```cel
     resource.name.startsWith("projects/tuned-xray-hxctm/databases/ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e")
     ```
   - **NÃO é necessário `roles/iam.serviceAccountTokenCreator`**, porque o Worker assina os Firebase Custom Tokens localmente via WebCrypto (`RS256`) utilizando a chave privada da própria conta de serviço.
   - **NUNCA atribua** `roles/datastore.user`, `roles/editor`, `roles/owner` nem `roles/firebase.admin` a esta conta de serviço.
3. Gere uma chave JSON para esta conta de serviço, guarde-a em cofre seguro e **nunca** a envie em chats, GitHub ou código-fonte.

---

## 2. Configurar Segredos no Cloudflare Workers

Execute os 3 comandos abaixo na raiz do projeto (o `wrangler` solicita o valor interativamente sem gravar em disco):

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_EMAIL
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY
npx wrangler secret put FIREBASE_WEB_API_KEY
```

- `FIREBASE_SERVICE_ACCOUNT_EMAIL`: campo `client_email` do JSON da conta de serviço.
- `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`: campo `private_key` completo (incluindo `-----BEGIN PRIVATE KEY-----` e `-----END PRIVATE KEY-----`).
- `FIREBASE_WEB_API_KEY`: chave Web API pública do projeto Firebase `tuned-xray-hxctm`.

---

## 3. Configurar Cloudflare KV Persistente (Rate Limiting Distribuído)

1. Crie o namespace KV real na sua conta Cloudflare:
   ```bash
   npx wrangler kv namespace create AUTH_RATE_LIMIT_KV
   ```
2. Copie o `id` real devolvido pelo comando e adicione o bloco seguinte a `wrangler.json`:
   ```json
   "kv_namespaces": [
     {
       "binding": "AUTH_RATE_LIMIT_KV",
       "id": "<SUBSTITUIR_PELO_ID_REAL_DEVOLVIDO_PELO_WRANGLER>"
     }
   ]
   ```

---

## 4. Regra Cloudflare WAF Rate Limiting (Camada de Borda)

No Cloudflare Dashboard (`jsmartservices.com` → **Security** → **WAF** → **Rate limiting rules**), crie duas regras:

1. **Login por telefone (`/api/v1/auth/login`):**
   - Expressão:
     `(http.request.method eq "POST" and http.request.uri.path eq "/api/v1/auth/login")`
   - Limiar sugerido: `15 pedidos / 1 minuto` por IP (`cf.connecting_ip`) → ação **Block** durante `5 minutos`.
2. **Recuperação por telefone (`/api/v1/auth/recovery/by-phone`):**
   - Expressão:
     `(http.request.method eq "POST" and http.request.uri.path eq "/api/v1/auth/recovery/by-phone")`
   - Limiar sugerido: `5 pedidos / 10 minutos` por IP (`cf.connecting_ip`) → ação **Block** durante `15 minutos`.

---

## 5. Ativação Segura em Fases (Zero Downtime)

### Fase C — Publicar Worker + Frontend mantendo `firestore.rules` transitórias
```bash
npm run build
npx wrangler deploy
```
Verifique em `GET https://jsmartservices.com/api/v1/config`:
- `"workerAuthConfigured": true`
- `"strictWorkerAuthOnly": false`

### Fase D — Validação controlada (sem criar contas fictícias nem alterar dados reais)
- Inicie sessão com uma conta real já existente (administrador ou conta própria autorizada).
- Confirme na aba Rede (DevTools) que:
  - `POST /api/v1/auth/login` devolve HTTP `200` apenas com `{ "success": true, "customToken": "..." }` (sem `authEmail`, `uid` ou `verificationState`).
  - A sessão mantém o UID original, permissões, recarregamento de página e funciona no Android WebView.
  - `POST /api/v1/auth/recovery/by-phone` devolve HTTP `200` genérico sem expor Gmail.

### Fase E — Bloqueio definitivo de `phone_login_index` e desativação do fallback antigo
Execute **APENAS** depois de a Fase D estar 100% confirmada:

1. Ative o modo estrito no `wrangler.json` alterando `"STRICT_WORKER_AUTH_ONLY": "true"` (e opcionalmente no build frontend `VITE_STRICT_WORKER_AUTH_ONLY=true`) e republique o Worker:
   ```bash
   VITE_STRICT_WORKER_AUTH_ONLY=true npm run build
   npx wrangler deploy
   ```
2. Aplique as regras definitivas (já validadas por ESLint):
   ```bash
   cp tests/isolated/phase2_phone_index_lockdown.rules firestore.rules
   npx eslint firestore.rules
   firebase deploy --only firestore:rules --project tuned-xray-hxctm
   ```

---

## 6. Reversão Rápida (Rollback)

- **Reverter regras Firestore:** restaurar o commit anterior de `firestore.rules` e executar `firebase deploy --only firestore:rules --project tuned-xray-hxctm`.
- **Reverter Worker:** no Cloudflare Dashboard (`Workers & Pages` → `jsmartservices` → `Deployments` → **Rollback**), ou repor `"STRICT_WORKER_AUTH_ONLY": "false"` e redeployar.
