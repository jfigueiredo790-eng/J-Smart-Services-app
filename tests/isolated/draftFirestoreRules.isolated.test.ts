/**
 * FASE C2 — SUITE ISOLADA DE AUDITORIA DAS REGRAS DRAFT (DRAFT_firestore.rules)
 * Valida:
 * 1. Invariantes estruturais de tests/isolated/DRAFT_firestore.rules (sem `allow ...: if true`).
 * 2. Matriz completa de leitura e escrita: catálogo público vs coleções funcionais protegidas.
 * 3. Privacidade estrita de email_uniqueness_index (ZERO leitura por terceiros) e endurecimento de phone_login_index.
 * 4. Anti-falsificação server-side de emailVerified / accountActivationStatus / pendingCreatedServerTimestamp.
 * 5. Orçamento de chamadas get()/exists()/let por operação (<= 10) e por writeBatch() (<= 20).
 *
 * ISOLAMENTO: Lê apenas tests/isolated/DRAFT_firestore.rules e simula em memória.
 * NÃO altera /firestore.rules e NÃO acede ao Firebase de produção.
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import {
  RESERVATION_TTL_MS,
  computeEmailIndexIdDraft,
  computePhoneIndexIdDraft
} from './draftRegistrationValidation';
import { DraftFirestoreRulesSimulator, SimAuthContext, simTimestamp } from './draftRulesEvaluator';

const draftRulesPath = resolve(__dirname, 'DRAFT_firestore.rules');
const draftRulesText = readFileSync(draftRulesPath, 'utf-8');

describe('FASE C2 [ISOLADO] — Auditoria Estática de tests/isolated/DRAFT_firestore.rules', () => {
  it('mantém rules_version = 2, catch-all deny e ZERO regras "allow ...: if true"', () => {
    expect(draftRulesText).toContain("rules_version = '2';");
    expect(draftRulesText).toMatch(/match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
    expect(draftRulesText).not.toMatch(/allow\s+(read|write|create|update|delete|get|list)\s*:\s*if\s+true\b/);
  });

  it('usa variáveis locais `let` para reduzir get()/exists() e define email_uniqueness_index e isExpiredPendingIndex', () => {
    expect(draftRulesText).toContain('let userPath = /databases/$(database)/documents/users/$(request.auth.uid);');
    expect(draftRulesText).toContain('let ownerPath = /databases/$(database)/documents/users/$(idxData.uid);');
    expect(draftRulesText).toContain('match /email_uniqueness_index/{emailHash}');
    expect(draftRulesText).toContain("duration.value(72, 'h')");
    expect(draftRulesText).toContain('request.auth.token.email_verified == true');
  });

  it('coloca o ramo do utilizador comum ANTES de isAdmin() nas coleções de registo em writeBatch()', () => {
    // Evita que utilizadores comuns executem as 3-4 leituras de isAdmin() durante writeBatch()
    expect(draftRulesText).toMatch(
      /match \/phone_login_index\/\{phoneHash\}[\s\S]*?allow create:[\s\S]*?\(isSignedIn\(\) && isValidPhoneIndexCreate\(incoming\(\)\)\) \|\|/
    );
    expect(draftRulesText).toMatch(
      /match \/email_uniqueness_index\/\{emailHash\}[\s\S]*?allow create:[\s\S]*?\(isSignedIn\(\) && isValidEmailIndexCreateOrReclaim\(incoming\(\)\)\) \|\|/
    );
    expect(draftRulesText).toMatch(
      /match \/users\/\{userId\}[\s\S]*?allow create:[\s\S]*?\(\(isOwner\(userId\) && isValidUserCreate\(incoming\(\), userId\)\) \|\| isAdmin\(\)\)/
    );
  });

  it('preserva account_recovery_requests para recuperação administrativa de contas antigas', () => {
    expect(draftRulesText).toContain('match /account_recovery_requests/{requestId}');
    expect(draftRulesText).toContain('isValidRecoveryRequestCreate(incoming(), requestId)');
  });
});

describe('FASE C2 [ISOLADO] — Segurança dos Índices e Anti-Falsificação Server-Side', () => {
  const buildSeededSim = () => {
    const sim = new DraftFirestoreRulesSimulator(Date.parse('2026-12-01T12:00:00.000Z'));

    const legacyUser: SimAuthContext = {
      uid: 'uid_legacy_1',
      email: '244923111111@phone.jsmartservices.com',
      emailVerified: false
    };
    const pendingUser: SimAuthContext = {
      uid: 'uid_pending_1',
      email: 'pendente.novo@gmail.com',
      emailVerified: false
    };
    const verifiedUser: SimAuthContext = {
      uid: 'uid_verified_1',
      email: 'verificado.novo@gmail.com',
      emailVerified: true
    };
    const attackerUser: SimAuthContext = {
      uid: 'uid_attacker_1',
      email: 'atacante.teste@gmail.com',
      emailVerified: true
    };
    const adminUser: SimAuthContext = {
      uid: 'uid_admin_1',
      email: 'jfigueiredo790@gmail.com',
      emailVerified: true
    };

    sim.seedDoc('users', legacyUser.uid, {
      id: legacyUser.uid,
      name: 'Cliente Legado',
      phone: '+244923111111',
      role: 'cliente',
      accountType: 'cliente'
    });
    sim.seedDoc('users', pendingUser.uid, {
      id: pendingUser.uid,
      name: 'Novo Pendente',
      phone: '+244923222222',
      email: 'pendente.novo@gmail.com',
      emailCanonical: 'pendentenovo@gmail.com',
      role: 'profissional',
      accountType: 'profissional',
      emailVerificationRequired: true,
      emailVerified: false,
      accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
      verified: false,
      pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
    });
    sim.seedDoc('users', verifiedUser.uid, {
      id: verifiedUser.uid,
      name: 'Novo Verificado',
      phone: '+244923333333',
      email: 'verificado.novo@gmail.com',
      emailCanonical: 'verificadonovo@gmail.com',
      role: 'cliente',
      accountType: 'cliente',
      emailVerificationRequired: true,
      emailVerified: true,
      accountActivationStatus: 'ACTIVE',
      verified: true,
      pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
    });

    const pendingEmailHash = computeEmailIndexIdDraft('pendentenovo@gmail.com');
    const verifiedEmailHash = computeEmailIndexIdDraft('verificadonovo@gmail.com');
    sim.seedDoc('email_uniqueness_index', pendingEmailHash, {
      uid: pendingUser.uid,
      verificationState: 'pending',
      pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
    });
    sim.seedDoc('email_uniqueness_index', verifiedEmailHash, {
      uid: verifiedUser.uid,
      verificationState: 'verified',
      pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
    });

    return {
      sim,
      legacyUser,
      pendingUser,
      verifiedUser,
      attackerUser,
      adminUser,
      pendingEmailHash,
      verifiedEmailHash
    };
  };

  it('email_uniqueness_index: ZERO leitura para visitantes e clientes terceiros; apenas o próprio dono ou admin pode ler', () => {
    const { sim, pendingUser, attackerUser, adminUser, pendingEmailHash } = buildSeededSim();

    // Visitante sem sessão -> NEGADO
    expect(sim.evaluate(null, 'email_uniqueness_index', pendingEmailHash, 'get').allowed).toBe(false);
    // Outro cliente autenticado e verificado -> NEGADO (impossível sondar se Gmail pertence a outro!)
    expect(sim.evaluate(attackerUser, 'email_uniqueness_index', pendingEmailHash, 'get').allowed).toBe(false);
    // Listagem por cliente comum -> NEGADO
    expect(sim.evaluate(attackerUser, 'email_uniqueness_index', '', 'list').allowed).toBe(false);
    // Dono do próprio hash -> PERMITIDO
    expect(sim.evaluate(pendingUser, 'email_uniqueness_index', pendingEmailHash, 'get').allowed).toBe(true);
    // Admin -> PERMITIDO
    expect(sim.evaluate(adminUser, 'email_uniqueness_index', pendingEmailHash, 'get').allowed).toBe(true);
    expect(sim.evaluate(adminUser, 'email_uniqueness_index', '', 'list').allowed).toBe(true);
  });

  it('bloqueia falsificação client-side de emailVerified, accountActivationStatus, verified e pendingCreatedServerTimestamp', () => {
    const { sim, pendingUser } = buildSeededSim();
    const existingPending = sim.getRawDoc('users', pendingUser.uid)!;

    // Tentativa 1: forjar emailVerified=true sem email_verified no token Auth
    expect(
      sim.evaluate(pendingUser, 'users', pendingUser.uid, 'update', {
        ...existingPending,
        emailVerified: true
      }).allowed
    ).toBe(false);

    // Tentativa 2: forjar accountActivationStatus='ACTIVE' sem email_verified no token Auth
    expect(
      sim.evaluate(pendingUser, 'users', pendingUser.uid, 'update', {
        ...existingPending,
        accountActivationStatus: 'ACTIVE'
      }).allowed
    ).toBe(false);

    // Tentativa 3: remover exigência emailVerificationRequired=false
    expect(
      sim.evaluate(pendingUser, 'users', pendingUser.uid, 'update', {
        ...existingPending,
        emailVerificationRequired: false
      }).allowed
    ).toBe(false);

    // Tentativa 4: adulterar pendingCreatedServerTimestamp
    expect(
      sim.evaluate(pendingUser, 'users', pendingUser.uid, 'update', {
        ...existingPending,
        pendingCreatedServerTimestamp: simTimestamp(sim.nowMs - 999999999)
      }).allowed
    ).toBe(false);

    // Quando o token Firebase Auth traz email_verified=true, a transição PENDING -> ACTIVE é PERMITIDA!
    const verifiedToken = { ...pendingUser, emailVerified: true };
    expect(
      sim.evaluate(verifiedToken, 'users', pendingUser.uid, 'update', {
        ...existingPending,
        emailVerified: true,
        accountActivationStatus: 'ACTIVE',
        verified: true
      }).allowed
    ).toBe(true);
  });

  it('impede reverter phone_login_index de verified para pending e protege reservas confirmadas após >72h', () => {
    const { sim, verifiedUser, attackerUser } = buildSeededSim();
    const phoneHash = computePhoneIndexIdDraft('+244923333333');
    sim.seedDoc('phone_login_index', phoneHash, {
      uid: verifiedUser.uid,
      authMode: 'verified_gmail',
      authEmail: 'verificado.novo@gmail.com',
      hasRealEmail: true,
      verificationState: 'verified',
      pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
    });

    // Dono não pode reverter 'verified' para 'pending'
    expect(
      sim.evaluate(verifiedUser, 'phone_login_index', phoneHash, 'update', {
        uid: verifiedUser.uid,
        authMode: 'verified_gmail',
        authEmail: 'verificado.novo@gmail.com',
        hasRealEmail: true,
        verificationState: 'pending',
        pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
      }).allowed
    ).toBe(false);

    // Mesmo após 10 dias, atacante NÃO consegue reclamar índice 'verified'
    sim.advanceTimeMs(10 * 24 * 60 * 60 * 1000);
    expect(
      sim.evaluate(attackerUser, 'phone_login_index', phoneHash, 'update', {
        uid: attackerUser.uid,
        authMode: 'verified_gmail',
        authEmail: 'atacante.teste@gmail.com',
        hasRealEmail: true,
        verificationState: 'pending',
        pendingCreatedServerTimestamp: simTimestamp(sim.nowMs)
      }).allowed
    ).toBe(false);
  });
});

describe('FASE C2 [ISOLADO] — Matriz de Coleções Públicas/Catálogo vs Protegidas & Orçamento writeBatch()', () => {
  it('preserva leitura do catálogo (professionals_public, categories, servicos, platform_settings) enquanto bloqueia escrita de pendentes e bloqueia coleções funcionais', () => {
    const sim = new DraftFirestoreRulesSimulator();
    const legacyAuth: SimAuthContext = {
      uid: 'leg_1',
      email: '244923000001@phone.jsmartservices.com',
      emailVerified: false
    };
    const pendingAuth: SimAuthContext = {
      uid: 'pend_1',
      email: 'novo.pendente@gmail.com',
      emailVerified: false
    };
    const verifiedAuth: SimAuthContext = {
      uid: 'ver_1',
      email: 'novo.verificado@gmail.com',
      emailVerified: true
    };

    sim.seedDoc('users', legacyAuth.uid, { id: legacyAuth.uid, name: 'Legado', phone: '+244923000001' });
    sim.seedDoc('users', pendingAuth.uid, {
      id: pendingAuth.uid,
      name: 'Pendente',
      phone: '+244923000002',
      email: 'novo.pendente@gmail.com',
      emailVerificationRequired: true,
      emailVerified: false,
      accountActivationStatus: 'PENDING_EMAIL_VERIFICATION'
    });
    sim.seedDoc('users', verifiedAuth.uid, {
      id: verifiedAuth.uid,
      name: 'Verificado',
      phone: '+244923000003',
      email: 'novo.verificado@gmail.com',
      emailVerificationRequired: true,
      emailVerified: true,
      accountActivationStatus: 'ACTIVE'
    });

    // 1. Catálogo PII-free (professionals_public, categories, servicos, platform_settings):
    // Leitura legítima preservada sem custo extra de get()
    for (const col of ['professionals_public', 'categories', 'servicos', 'platform_settings']) {
      const legRead = sim.evaluate(legacyAuth, col, 'item_1', 'get');
      const verRead = sim.evaluate(verifiedAuth, col, 'item_1', 'get');
      expect(legRead.allowed).toBe(true);
      expect(legRead.readCallsCount).toBe(0);
      expect(verRead.allowed).toBe(true);
      expect(verRead.readCallsCount).toBe(0);
    }

    // 2. Profissional novo PENDENTE NÃO pode publicar cartão em professionals_public!
    expect(
      sim.evaluate(pendingAuth, 'professionals_public', pendingAuth.uid, 'create', {
        name: 'Profissional Não Verificado',
        categories: ['eletricidade']
      }).allowed
    ).toBe(false);

    // Profissional LEGADO ou VERIFICADO PODE publicar em professionals_public
    expect(
      sim.evaluate(legacyAuth, 'professionals_public', legacyAuth.uid, 'create', {
        name: 'Profissional Legado',
        categories: ['eletricidade']
      }).allowed
    ).toBe(true);
    expect(
      sim.evaluate(verifiedAuth, 'professionals_public', verifiedAuth.uid, 'create', {
        name: 'Profissional Verificado',
        categories: ['eletricidade']
      }).allowed
    ).toBe(true);

    // 3. Coleções funcionais/privadas protegidas: BLOQUEADAS para conta nova pendente (leitura e escrita),
    // PERMITIDAS para contas legadas e contas novas verificadas!
    const protectedCols = [
      'service_requests',
      'chat_messages',
      'conversations',
      'wallet_transactions',
      'reports',
      'support_tickets',
      'app_notifications',
      'trial_claims'
    ];
    for (const col of protectedCols) {
      expect(sim.evaluate(pendingAuth, col, 'doc_1', 'get').allowed).toBe(false);
      expect(sim.evaluate(pendingAuth, col, 'doc_1', 'create', { title: 'x' }).allowed).toBe(false);
      expect(sim.evaluate(legacyAuth, col, 'doc_1', 'get').allowed).toBe(true);
      expect(sim.evaluate(verifiedAuth, col, 'doc_1', 'get').allowed).toBe(true);
    }

    // 4. Conta nova pendente PODE criar reviews? NÃO! (Apenas leitura de catálogo permitida)
    expect(
      sim.evaluate(pendingAuth, 'reviews', 'rev_1', 'create', {
        clientId: pendingAuth.uid,
        rating: 5
      }).allowed
    ).toBe(false);
    expect(
      sim.evaluate(verifiedAuth, 'reviews', 'rev_1', 'create', {
        clientId: verifiedAuth.uid,
        rating: 5
      }).allowed
    ).toBe(true);
  });

  it('audita orçamento de chamadas get()/exists() em writeBatch(): 0 em registo novo, <= 4 em reclamação dupla >72h (limite = 20)', () => {
    const sim = new DraftFirestoreRulesSimulator(Date.parse('2026-12-01T12:00:00.000Z'));
    const phoneHash = computePhoneIndexIdDraft('+244923900001');
    const emailHash = computeEmailIndexIdDraft('reclaimteste@gmail.com');

    // Cenário A: Registo novo limpo (4 documentos: phone_login_index + email_uniqueness_index + users + professionals)
    const user1: SimAuthContext = {
      uid: 'uid_batch_1',
      email: 'reclaim.teste@gmail.com',
      emailVerified: false
    };
    const ts1 = simTimestamp(sim.nowMs);
    const batchFresh = sim.executeBatch(user1, [
      {
        collection: 'phone_login_index',
        docId: phoneHash,
        op: 'create',
        incoming: {
          uid: user1.uid,
          authMode: 'verified_gmail',
          authEmail: user1.email,
          hasRealEmail: true,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: ts1
        }
      },
      {
        collection: 'email_uniqueness_index',
        docId: emailHash,
        op: 'create',
        incoming: {
          uid: user1.uid,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: ts1
        }
      },
      {
        collection: 'users',
        docId: user1.uid,
        op: 'create',
        incoming: {
          id: user1.uid,
          name: 'Primeiro Registo',
          phone: '+244923900001',
          email: user1.email,
          emailCanonical: 'reclaimteste@gmail.com',
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: ts1
        }
      },
      {
        collection: 'professionals',
        docId: user1.uid,
        op: 'create',
        incoming: {
          id: user1.uid,
          name: 'Primeiro Registo',
          phone: '+244923900001',
          email: user1.email,
          emailCanonical: 'reclaimteste@gmail.com',
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: ts1
        }
      }
    ]);

    expect(batchFresh.allowed).toBe(true);
    expect(batchFresh.totalReadCalls).toBe(0); // ZERO get()/exists() graças ao curto-circuito!
    expect(batchFresh.maxSingleDocReadCalls).toBe(0);

    // Cenário B: Pior caso — reclamação SIMULTÂNEA de AMBOS os índices expirados (>72h) num único writeBatch() de 4 docs
    sim.advanceTimeMs(RESERVATION_TTL_MS + 60 * 1000);
    const user2: SimAuthContext = {
      uid: 'uid_batch_2',
      email: 'reclaimteste@gmail.com',
      emailVerified: false
    };
    const ts2 = simTimestamp(sim.nowMs);
    const batchDoubleReclaim = sim.executeBatch(user2, [
      {
        collection: 'phone_login_index',
        docId: phoneHash,
        op: 'update',
        incoming: {
          uid: user2.uid,
          authMode: 'verified_gmail',
          authEmail: user2.email,
          hasRealEmail: true,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: ts2
        }
      },
      {
        collection: 'email_uniqueness_index',
        docId: emailHash,
        op: 'update',
        incoming: {
          uid: user2.uid,
          verificationState: 'pending',
          pendingCreatedServerTimestamp: ts2
        }
      },
      {
        collection: 'users',
        docId: user2.uid,
        op: 'create',
        incoming: {
          id: user2.uid,
          name: 'Segundo Registo Reclaim',
          phone: '+244923900001',
          email: user2.email,
          emailCanonical: 'reclaimteste@gmail.com',
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: ts2
        }
      },
      {
        collection: 'professionals',
        docId: user2.uid,
        op: 'create',
        incoming: {
          id: user2.uid,
          name: 'Segundo Registo Reclaim',
          phone: '+244923900001',
          email: user2.email,
          emailCanonical: 'reclaimteste@gmail.com',
          emailVerificationRequired: true,
          emailVerified: false,
          accountActivationStatus: 'PENDING_EMAIL_VERIFICATION',
          verified: false,
          pendingCreatedServerTimestamp: ts2
        }
      }
    ]);

    expect(batchDoubleReclaim.allowed).toBe(true);
    expect(batchDoubleReclaim.maxSingleDocReadCalls).toBeLessThanOrEqual(2); // limite Firestore = 10
    expect(batchDoubleReclaim.totalReadCalls).toBeLessThanOrEqual(4); // limite Firestore = 20

    // Cenário C: Ativação pós-confirmação (5 documentos: users + phone_login_index + email_uniqueness_index + professionals + professionals_public)
    const user2Verified: SimAuthContext = { ...user2, emailVerified: true };
    const batchActivation = sim.executeBatch(user2Verified, [
      {
        collection: 'users',
        docId: user2.uid,
        op: 'update',
        incoming: {
          ...sim.getRawDoc('users', user2.uid)!,
          emailVerified: true,
          accountActivationStatus: 'ACTIVE',
          verified: true
        }
      },
      {
        collection: 'phone_login_index',
        docId: phoneHash,
        op: 'update',
        incoming: {
          ...sim.getRawDoc('phone_login_index', phoneHash)!,
          verificationState: 'verified'
        }
      },
      {
        collection: 'email_uniqueness_index',
        docId: emailHash,
        op: 'update',
        incoming: {
          ...sim.getRawDoc('email_uniqueness_index', emailHash)!,
          verificationState: 'verified'
        }
      },
      {
        collection: 'professionals',
        docId: user2.uid,
        op: 'update',
        incoming: {
          ...sim.getRawDoc('professionals', user2.uid)!,
          emailVerified: true,
          accountActivationStatus: 'ACTIVE',
          verified: true
        }
      },
      {
        collection: 'professionals_public',
        docId: user2.uid,
        op: 'create',
        incoming: {
          id: user2.uid,
          name: 'Segundo Registo Reclaim',
          categories: ['eletricidade']
        }
      }
    ]);

    expect(batchActivation.allowed).toBe(true);
    expect(batchActivation.totalReadCalls).toBe(0); // email_verified == true curto-circuita isLegacyOrVerifiedAccount() com 0 get()!
  });
});
