# Guia de Preparação e Ativação — Alternativa 1: Google Cloud Run + ADC (Sem Chave Privada JSON)

**Plataforma:** J Smart Services Angola (`https://jsmartservices.com`)  
**Worker Cloudflare:** `jsmartservices`  
**Projeto Firebase / GCP:** `tuned-xray-hxctm`  
**Base de Dados Firestore Nomeada:** `ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e`  
**Pasta isolada do microserviço:** `cloud-run-auth/`

> **AVISO IMPORTANTE:** Nenhuma API foi ativada, nenhum Upgrade/faturação foi iniciado, nenhuma Service Account foi criada e nenhuma alteração foi publicada em produção. Execute os passos abaixo **apenas** quando decidir avançar.

---

## 1. Arquitetura (Zero Chave Privada JSON)

```text
[Web / Android WebView: https://jsmartservices.com]
   │ POST /api/v1/auth/login  { phone, password, legacyEmail? }
   ▼
[Cloudflare Worker: jsmartservices]
   • Valida Origin, Content-Type, payload <= 4 KB, nonce X-Request-Id
   • Aplica Rate Limiting progressivo (Cloudflare KV + WAF)
   • Assina pedido com HMAC-SHA256 (X-JSmart-Timestamp + X-JSmart-Request-Id + X-JSmart-Signature)
   ▼
[Google Cloud Run: jsmart-auth (dentro do projeto tuned-xray-hxctm)]
   • Verifica assinatura HMAC-SHA256 (janela ±60s + anti-replay)
   • Usa Application Default Credentials (ADC) nativas — ZERO ficheiro JSON!
   • Lê privadamente `phone_login_index/{ph_<sha256>}` na base nomeada via firebase-admin
   • Valida palavra-passe via Firebase Identity Toolkit (`accounts:signInWithPassword`)
   • Emite Custom Token curto apenas com `uid` original via ADC (`iamcredentials.signBlob`)
   ▼
[Cloudflare Worker devolve exclusivamente { success: true, customToken }]
   ▼
[Frontend chama signInWithCustomToken(auth, customToken) — UID, senha e sessão preservados]
```

---

## 2. Verificação Prévia de Propriedade e Custos (Antes de Qualquer Comando)

1. **Verifique se `tuned-xray-hxctm` está em Starter Tier (Google-hosted):**
   - Aceda a `https://console.cloud.google.com/welcome` com o projeto `tuned-xray-hxctm`.
   - Se estiver em **Starter Tier**, será necessário fazer **Upgrade ("grow out")** associando uma conta de faturação Google Cloud (`https://docs.cloud.google.com/docs/starter-tier`). O Upgrade mantém o **mesmo `projectId`**, a **mesma base de dados Firestore** e **todas as contas reais intactas**.
2. **Estimativa de custos (transparência):**
   - **Google Cloud Run** possui um free tier mensal generoso (2 milhões de pedidos/mês, 180.000 vCPU-segundos, 360.000 GiB-segundos) quando configurado com `--min-instances=0` (escala a zero).
   - **Secret Manager / Artifact Registry / Cloud Build** têm pequenas parcelas gratuitas; acima dos limites gratuitos aplica-se faturação pay-as-you-go da Google Cloud. Recomenda-se configurar um **Budget Alert** (ex.: $5/mês) na Google Cloud Billing antes do deploy.

---

## 3. APIs Google Cloud Necessárias (Projeto `tuned-xray-hxctm`)

```bash
gcloud config set project tuned-xray-hxctm
gcloud services enable \
  run.googleapis.com \
  iamcredentials.googleapis.com \
  secretmanager.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com
```

---

## 4. Permissões IAM Mínimas da Service Account do Cloud Run

Crie uma Service Account dedicada exclusivamente ao microserviço Cloud Run (ex.: `jsmart-cloudrun-auth@tuned-xray-hxctm.iam.gserviceaccount.com`):

```bash
gcloud iam service-accounts create jsmart-cloudrun-auth \
  --display-name="J Smart Cloud Run Auth (ADC Read-Only)"
```

Atribua **EXCLUSIVAMENTE** estas permissões mínimas (sem `owner`, `editor`, `datastore.user` ou `firebase.admin`):

1. **Leitura privada do Firestore:** `roles/datastore.viewer`
   - *Nota transparente:* o IAM da Google Cloud não restringe por coleção individual; `roles/datastore.viewer` concede leitura à base de dados/projeto Firestore. Para limitar à base nomeada específica, aplique a **IAM Condition** abaixo:
   ```bash
   gcloud projects add-iam-policy-binding tuned-xray-hxctm \
     --member="serviceAccount:jsmart-cloudrun-auth@tuned-xray-hxctm.iam.gserviceaccount.com" \
     --role="roles/datastore.viewer" \
     --condition='expression=resource.name.startsWith("projects/tuned-xray-hxctm/databases/ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e"),title=jsmart-named-db-readonly'
   ```
2. **Assinatura ADC de Firebase Custom Tokens (sem chave JSON):** `roles/iam.serviceAccountTokenCreator` **apenas sobre a própria Service Account** (não ao nível do projeto inteiro!):
   ```bash
   gcloud iam service-accounts add-iam-policy-binding \
     jsmart-cloudrun-auth@tuned-xray-hxctm.iam.gserviceaccount.com \
     --member="serviceAccount:jsmart-cloudrun-auth@tuned-xray-hxctm.iam.gserviceaccount.com" \
     --role="roles/iam.serviceAccountTokenCreator"
   ```
3. **Leitura dos 2 segredos do Secret Manager:** `roles/secretmanager.secretAccessor` apenas nos segredos `jsmart-firebase-web-api-key` e `jsmart-cloudrun-proxy-secret`.

---

## 5. Segredos a Criar (Zero Chave Privada JSON GCP!)

1. Gere localmente um segredo HMAC aleatório de 256 bits (não é uma chave GCP — serve apenas para autenticar chamadas Worker → Cloud Run):
   ```bash
   openssl rand -hex 32
   ```
2. Guarde no **Google Secret Manager**:
   - `jsmart-firebase-web-api-key` (chave pública Web do projeto `tuned-xray-hxctm`)
   - `jsmart-cloudrun-proxy-secret` (valor aleatório de 64 hex gerado acima)
3. Faça o deploy do microserviço isolado a partir da pasta `cloud-run-auth/`:
   ```bash
   gcloud run deploy jsmart-auth \
     --source ./cloud-run-auth \
     --region europe-west1 \
     --service-account jsmart-cloudrun-auth@tuned-xray-hxctm.iam.gserviceaccount.com \
     --allow-unauthenticated \
     --min-instances 0 \
     --max-instances 5 \
     --memory 256Mi \
     --cpu 1 \
     --set-env-vars "FIREBASE_PROJECT_ID=tuned-xray-hxctm,FIREBASE_DATABASE_ID=ai-studio-jsmartservices-dd54ef3d-8456-4336-a85a-7d7350f4594e" \
     --set-secrets "FIREBASE_WEB_API_KEY=jsmart-firebase-web-api-key:latest,CLOUD_RUN_PROXY_SECRET=jsmart-cloudrun-proxy-secret:latest"
   ```
   *(Mesmo com `--allow-unauthenticated` para permitir chamadas HTTPS a partir do Cloudflare Worker, **todos os endpoints internos rejeitam imediatamente com HTTP 401** qualquer pedido sem assinatura criptográfica HMAC-SHA256 válida dentro da janela de ±60s e nonce único.)*
4. Configure apenas 2 segredos no **Cloudflare Worker (`jsmartservices`)**:
   ```bash
   npx wrangler secret put CLOUD_RUN_AUTH_URL
   # Cole o URL HTTPS oficial devolvido pelo Cloud Run (ex.: https://jsmart-auth-xxxxx-ew.a.run.app)

   npx wrangler secret put CLOUD_RUN_PROXY_SECRET
   # Cole o mesmo valor aleatório de 64 hex guardado no Secret Manager
   ```
5. *(Recomendado)* Crie o namespace KV para rate limiting distribuído (`npx wrangler kv namespace create AUTH_RATE_LIMIT_KV`) e as 2 regras de WAF Rate Limiting na Cloudflare.

---

## 6. Ativação Faseada Segura (Zero Downtime)

1. **Fase C — Publicar Worker mantendo `firestore.rules` transitórias e `STRICT_WORKER_AUTH_ONLY="false"`:**
   ```bash
   npm run build && npx wrangler deploy
   ```
   Confirme em `GET https://jsmartservices.com/api/v1/config`:
   - `"workerAuthConfigured": true`
   - `"workerAuthBackend": "cloud_run_adc"`
   - `"strictWorkerAuthOnly": false`
2. **Fase D — Validação real controlada (sem criar contas fictícias nem alterar dados reais):**
   - Inicie sessão com uma conta real autorizada do administrador (Web + Android WebView).
   - Confirme que `POST /api/v1/auth/login` responde `200 { "success": true, "customToken": "..." }`, que o UID/sessão se mantêm intactos e que `POST /api/v1/auth/recovery/by-phone` não expõe Gmail.
3. **Fase E — Só após Fase D 100% validada:**
   - Alterar `"STRICT_WORKER_AUTH_ONLY": "true"` em `wrangler.json` e publicar Worker + frontend com `VITE_STRICT_WORKER_AUTH_ONLY=true`.
   - Substituir `firestore.rules` por `tests/isolated/phase2_phone_index_lockdown.rules` e publicar no Firebase (`firebase deploy --only firestore:rules --project tuned-xray-hxctm`).

---

## 7. Reversão Rápida (Rollback)

- **Reverter regras Firestore:** repor o commit anterior de `firestore.rules` e republicar.
- **Desligar proxy Cloud Run:** remover `CLOUD_RUN_AUTH_URL` do Cloudflare Worker ou repor `STRICT_WORKER_AUTH_ONLY="false"` e fazer rollback no Cloudflare Dashboard. Zero dados ou contas são afetados.
