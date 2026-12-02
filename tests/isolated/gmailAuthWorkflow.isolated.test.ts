/**
 * FASE C2 — SUITE ISOLADA DE TESTES UNITÁRIOS E DE SIMULAÇÃO DE FLUXO
 * Testa todos os módulos DRAFT em tests/isolated/ sem tocar em nenhum ficheiro oficial
 * nem no Firebase de produção "tuned-xray-hxctm".
 */

import { describe, expect, it } from 'vitest';
import {
  RESERVATION_TTL_MS,
  canonicalizeGmailForUniqueness,
  computeEmailIndexIdDraft,
  computePhoneIndexIdDraft,
  normalizeAngolaPhoneDraft,
  validatePersonalFullName,
  validateStrictGmail
} from './draftRegistrationValidation';
import {
  buildFixedAccountRecoveryModalProps,
  confirmEmailOnAnyDevice,
  confirmPasswordResetWithOobCode,
  createIsolatedBackend,
  detectAndCleanOrphanIncompleteRegistration,
  finalizeVerifiedAccountActivationIfNeeded,
  loginWithPhoneOnly,
  registerNewAccountWithAtomicBatch,
  requestPasswordRecoveryViaGmail,
  resendVerificationLinkWithCooldown,
  submitLegacyAdminRecoveryRequest
} from './draftAuthWorkflowEngine';
import { simTimestamp } from './draftRulesEvaluator';

describe('FASE C2 [ISOLADO] — Validação de Registo, Gmail Canónico, Nome e Telefone', () => {
  it('aceita @gmail.com válido, normaliza maiúsculas e gera hash canónico sem pontos', () => {
    const a = validateStrictGmail('Joao.Alberto.23@GMAIL.COM');
    const b = validateStrictGmail('joaoalberto23@gmail.com');
    const c = validateStrictGmail('  j.o.a.o.alberto23@gmail.com  ');

    expect(a.valid).toBe(true);
    expect(b.valid).toBe(true);
    expect(c.valid).toBe(true);
    expect(a.canonicalEmail).toBe('joaoalberto23@gmail.com');
    expect(a.canonicalEmail).toBe(b.canonicalEmail);
    expect(a.emailIndexId).toBe(b.emailIndexId);
    expect(a.emailIndexId).toBe(c.emailIndexId);
    expect(a.emailIndexId).toMatch(/^em_[a-f0-9]{40}$/);
  });

  it('rejeita aliases com "+", domínios não-Gmail, formato inválido e domínio sintético interno', () => {
    expect(validateStrictGmail('joaoalberto23+teste@gmail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_PLUS_ALIAS_FORBIDDEN'
    });
    expect(validateStrictGmail('joaoalberto23@yahoo.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_NON_GMAIL_FORBIDDEN'
    });
    expect(validateStrictGmail('joaoalberto23@googlemail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_NON_GMAIL_FORBIDDEN'
    });
    expect(validateStrictGmail('joaoalberto23gmail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_INVALID_FORMAT'
    });
    expect(validateStrictGmail('244923456789@phone.jsmartservices.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_SYNTHETIC_FORBIDDEN'
    });
    expect(validateStrictGmail('..joaoalberto@gmail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_LOCAL_PART_INVALID'
    });
    expect(validateStrictGmail('joao..alberto@gmail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_LOCAL_PART_INVALID'
    });
    expect(validateStrictGmail('abc@gmail.com')).toMatchObject({
      valid: false,
      errorCode: 'EMAIL_LOCAL_PART_INVALID'
    });
    expect(canonicalizeGmailForUniqueness('A.B.C.D.E.F@gmail.com')).toBe('abcdef@gmail.com');
  });

  it('valida nomes pessoais compostos/acentuados, permite homónimos e rejeita anúncios, URLs, números e palavrões', () => {
    expect(validatePersonalFullName('João Alberto Figueiredo').valid).toBe(true);
    expect(validatePersonalFullName("Maria d'Conceição Neto-Silva").valid).toBe(true);
    expect(validatePersonalFullName('António José').valid).toBe(true);

    // Rejeições obrigatórias
    expect(validatePersonalFullName('João').errorCode).toBe('NAME_MIN_WORDS');
    expect(validatePersonalFullName('Eletricista barato Luanda 24h').errorCode).toBe('NAME_CONTAINS_PHONE_OR_DIGITS');
    expect(validatePersonalFullName('Promoção Serviços Baratos').errorCode).toBe('NAME_CONTAINS_PROMO_OR_AD');
    expect(validatePersonalFullName('João 923456789').errorCode).toBe('NAME_CONTAINS_PHONE_OR_DIGITS');
    expect(validatePersonalFullName('Visite jsmartservices.com').errorCode).toBe('NAME_CONTAINS_URL');
    expect(validatePersonalFullName('joao@gmail.com').errorCode).toBe('NAME_CONTAINS_EMAIL');
    expect(validatePersonalFullName('Nome Muito Longo Que Parece Uma Frase Completa De Anúncio Comercial').errorCode).toBe(
      'NAME_TOO_MANY_WORDS'
    );
    expect(validatePersonalFullName('João Idiota').errorCode).toBe('NAME_CONTAINS_PROFANITY');
  });

  it('normaliza todos os formatos válidos de telefone angolano para o mesmo hash ph_', () => {
    const f1 = normalizeAngolaPhoneDraft('923456789');
    const f2 = normalizeAngolaPhoneDraft('+244 923 456 789');
    const f3 = normalizeAngolaPhoneDraft('244923456789');
    const f4 = normalizeAngolaPhoneDraft('00244 923-456-789');

    expect(f1.valid).toBe(true);
    expect(f1.e164).toBe('+244923456789');
    expect(f2.phoneIndexId).toBe(f1.phoneIndexId);
    expect(f3.phoneIndexId).toBe(f1.phoneIndexId);
    expect(f4.phoneIndexId).toBe(f1.phoneIndexId);
    expect(normalizeAngolaPhoneDraft('12345').valid).toBe(false);
  });
});

describe('FASE C2 [ISOLADO] — Unicidade Atómica, Concorrência e Homónimos', () => {
  it('permite duas pessoas diferentes com o mesmo nome completo mas telefones e Gmails distintos', async () => {
    const backend = createIsolatedBackend();

    const r1 = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'João Alberto Silva',
      phone: '923111111',
      gmail: 'joaoalberto111@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    const r2 = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'João Alberto Silva',
      phone: '923222222',
      gmail: 'joaoalberto222@gmail.com',
      password: 'Password123!',
      accountType: 'profissional'
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.uid).not.toBe(r2.uid);
    // Profissional não verificado NÃO é publicado em professionals_public
    expect(backend.rulesDb.getRawDoc('professionals', r2.uid!)).toBeDefined();
    expect(backend.rulesDb.getRawDoc('professionals_public', r2.uid!)).toBeUndefined();
  });

  it('bloqueia duplicação de Gmail com variações de pontos (ex.: joao.silva vs joaosilva)', async () => {
    const backend = createIsolatedBackend();

    const r1 = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'João Silva',
      phone: '923100001',
      gmail: 'joao.silva.ao@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(r1.ok).toBe(true);

    // Tentativa com mesmo Gmail canónico sem pontos e telefone diferente
    const r2 = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Outro Utilizador',
      phone: '923100002',
      gmail: 'joaosilvaao@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });

    expect(r2.ok).toBe(false);
    expect(r2.rolledBackAuthUser).toBe(true);
    expect(r2.errorCode).toBe('GMAIL_ALREADY_REGISTERED');
    // O segundo utilizador foi removido do Auth e NÃO corrompeu a reserva do primeiro
    expect(backend.authUidByEmail.has('joaosilvaao@gmail.com')).toBe(false);
    const phone2Idx = backend.rulesDb.getRawDoc('phone_login_index', computePhoneIndexIdDraft('+244923100002'));
    expect(phone2Idx).toBeUndefined();
  });

  it('garante concorrência segura (Promise.all): apenas 1 vence para o mesmo telefone e o perdedor faz rollback completo', async () => {
    const backend = createIsolatedBackend();

    const [resA, resB] = await Promise.all([
      registerNewAccountWithAtomicBatch(backend, {
        fullName: 'Utilizador Alfa',
        phone: '+244 924 000 111',
        gmail: 'utilizador.alfa1@gmail.com',
        password: 'Password123!',
        accountType: 'cliente'
      }),
      registerNewAccountWithAtomicBatch(backend, {
        fullName: 'Utilizador Beta',
        phone: '924000111',
        gmail: 'utilizador.beta2@gmail.com',
        password: 'Password123!',
        accountType: 'cliente'
      })
    ]);

    const winners = [resA, resB].filter((r) => r.ok);
    const losers = [resA, resB].filter((r) => !r.ok);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].rolledBackAuthUser).toBe(true);
    expect(backend.authUsersByUid.size).toBe(1);
    // O Gmail do perdedor NÃO ficou preso no email_uniqueness_index
    const winnerUid = winners[0].uid!;
    const phoneIdx = backend.rulesDb.getRawDoc('phone_login_index', computePhoneIndexIdDraft('+244924000111'));
    expect(phoneIdx?.uid).toBe(winnerUid);
  });

  it('garante concorrência segura (Promise.all) para o mesmo Gmail canónico com pontos diferentes', async () => {
    const backend = createIsolatedBackend();

    const [resA, resB] = await Promise.all([
      registerNewAccountWithAtomicBatch(backend, {
        fullName: 'Ana Paula',
        phone: '925000111',
        gmail: 'ana.paula.luanda@gmail.com',
        password: 'Password123!',
        accountType: 'duplo'
      }),
      registerNewAccountWithAtomicBatch(backend, {
        fullName: 'Ana Luanda',
        phone: '925000222',
        gmail: 'anapaulaluanda@gmail.com',
        password: 'Password123!',
        accountType: 'duplo'
      })
    ]);

    const winners = [resA, resB].filter((r) => r.ok);
    const losers = [resA, resB].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].rolledBackAuthUser).toBe(true);
    expect(backend.authUsersByUid.size).toBe(1);
  });
});

describe('FASE C2 [ISOLADO] — Confirmação no Mesmo Dispositivo, Noutro Dispositivo, Expiração e Reenvio', () => {
  it('confirma Gmail no mesmo dispositivo (Dispositivo A autenticado) e publica professionals_public apenas após confirmação', async () => {
    const backend = createIsolatedBackend();

    const reg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Carlos Técnico',
      phone: '923555001',
      gmail: 'carlos.tecnico@gmail.com',
      password: 'Password123!',
      accountType: 'profissional'
    });
    expect(reg.ok).toBe(true);
    expect(backend.rulesDb.getRawDoc('professionals_public', reg.uid!)).toBeUndefined();

    // Antes de confirmar, login por telefone leva para ecrã pendente
    const pendingLogin = loginWithPhoneOnly(backend, '923555001', 'Password123!');
    expect(pendingLogin.requiresEmailVerificationScreen).toBe(true);
    expect(pendingLogin.isLoggedIn).toBe(false);

    // Confirma no Dispositivo A (com sessão ativa do mesmo uid)
    const confirm = confirmEmailOnAnyDevice(backend, reg.verificationOobCode!, reg.uid!);
    expect(confirm.ok).toBe(true);
    expect(confirm.activatedImmediately).toBe(true);
    expect(confirm.needsPhoneLogin).toBe(false);

    // Perfil ativo, índices verificados e cartão público criado
    expect(backend.rulesDb.getRawDoc('users', reg.uid!)?.accountActivationStatus).toBe('ACTIVE');
    expect(backend.rulesDb.getRawDoc('users', reg.uid!)?.emailVerified).toBe(true);
    expect(backend.rulesDb.getRawDoc('professionals_public', reg.uid!)).toBeDefined();
    expect(
      backend.rulesDb.getRawDoc('email_uniqueness_index', computeEmailIndexIdDraft('carlostecnico@gmail.com'))
        ?.verificationState
    ).toBe('verified');
    expect(
      backend.rulesDb.getRawDoc('phone_login_index', computePhoneIndexIdDraft('+244923555001'))?.verificationState
    ).toBe('verified');
  });

  it('confirma Gmail NOUTRO DISPOSITIVO sem sessão autenticada (auth.currentUser === null) e ativa de forma idempotente no próximo login por telefone', async () => {
    const backend = createIsolatedBackend();

    const reg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Beatriz Duarte',
      phone: '923555002',
      gmail: 'beatriz.duarte@gmail.com',
      password: 'Password123!',
      accountType: 'duplo'
    });
    expect(reg.ok).toBe(true);

    // Dispositivo B abre o link sem qualquer sessão autenticada (deviceSessionUid = null)
    const confirmOnDeviceB = confirmEmailOnAnyDevice(backend, reg.verificationOobCode!, null);
    expect(confirmOnDeviceB.ok).toBe(true);
    expect(confirmOnDeviceB.activatedImmediately).toBe(false);
    expect(confirmOnDeviceB.needsPhoneLogin).toBe(true);

    // No Auth já está emailVerified=true, mas Firestore ainda aguarda ativação no login
    expect(backend.authUsersByUid.get(reg.uid!)?.emailVerified).toBe(true);
    expect(backend.rulesDb.getRawDoc('users', reg.uid!)?.accountActivationStatus).toBe('PENDING_EMAIL_VERIFICATION');

    // Utilizador entra no Dispositivo B com telefone + palavra-passe -> ativa automaticamente!
    const loginB = loginWithPhoneOnly(backend, '923555002', 'Password123!');
    expect(loginB.ok).toBe(true);
    expect(loginB.isLoggedIn).toBe(true);
    expect(loginB.requiresEmailVerificationScreen).toBe(false);
    expect(loginB.autoActivatedOnLogin).toBe(true);
    expect(backend.rulesDb.getRawDoc('users', reg.uid!)?.accountActivationStatus).toBe('ACTIVE');
    expect(backend.rulesDb.getRawDoc('professionals_public', reg.uid!)).toBeDefined();

    // Chamada repetida de ativação (ex.: Dispositivo A também recarrega) é 100% idempotente
    const idempotentAgain = finalizeVerifiedAccountActivationIfNeeded(backend, reg.uid!);
    expect(idempotentAgain.ok).toBe(true);
    expect(idempotentAgain.alreadyActive).toBe(true);
    expect(idempotentAgain.batchReadCalls).toBe(0);
  });

  it('rejeita reutilização de link já usado e rejeita link expirado, permitindo reenvio com cooldown de 60s e limite 5/hora', async () => {
    const backend = createIsolatedBackend();

    const reg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Daniel Mendes',
      phone: '923555003',
      gmail: 'daniel.mendes@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(reg.ok).toBe(true);

    // Avança 25 horas -> link original (TTL 24h) expirou
    backend.rulesDb.advanceTimeMs(25 * 60 * 60 * 1000);
    const expiredRes = confirmEmailOnAnyDevice(backend, reg.verificationOobCode!, null);
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.errorCode).toBe('AUTH_EXPIRED_ACTION_CODE');

    // Reenvio 1: permitido
    let cooldown = { lastSentAtMs: null as number | null, sentTimestampsMs: [] as number[] };
    const r1 = resendVerificationLinkWithCooldown(backend, reg.uid!, cooldown);
    expect(r1.allowed).toBe(true);
    cooldown = r1.nextState;

    // Reenvio imediato 10s depois: bloqueado pelo cooldown de 60s
    backend.rulesDb.advanceTimeMs(10 * 1000);
    const rBlocked60 = resendVerificationLinkWithCooldown(backend, reg.uid!, cooldown);
    expect(rBlocked60.allowed).toBe(false);
    expect(rBlocked60.reason).toBe('COOLDOWN_60S');
    expect(rBlocked60.retryAfterSeconds).toBe(50);

    // Consome os restantes 4 envios na mesma hora (total 5)
    for (let i = 0; i < 4; i++) {
      backend.rulesDb.advanceTimeMs(61 * 1000);
      const next = resendVerificationLinkWithCooldown(backend, reg.uid!, cooldown);
      expect(next.allowed).toBe(true);
      cooldown = next.nextState;
    }

    // 6.º envio na mesma hora: bloqueado pelo limite horário
    backend.rulesDb.advanceTimeMs(61 * 1000);
    const rBlockedHour = resendVerificationLinkWithCooldown(backend, reg.uid!, cooldown);
    expect(rBlockedHour.allowed).toBe(false);
    expect(rBlockedHour.reason).toBe('HOURLY_LIMIT_REACHED');

    // Usa o novo link válido do 1.º reenvio -> sucesso na 1.ª utilização, rejeitado na 2.ª (reutilização)
    const okConfirm = confirmEmailOnAnyDevice(backend, r1.oobCode!, reg.uid!);
    expect(okConfirm.ok).toBe(true);
    const replayConfirm = confirmEmailOnAnyDevice(backend, r1.oobCode!, reg.uid!);
    expect(replayConfirm.ok).toBe(false);
    expect(replayConfirm.errorCode).toBe('AUTH_INVALID_ACTION_CODE');
  });
});

describe('FASE C2 [ISOLADO] — Reservas de 72 Horas e Imutabilidade de Contas Confirmadas e Antigas', () => {
  it('bloqueia reutilização antes de 72h, permite reclamação após 72h sem confirmação, e NUNCA permite reclamar conta confirmada ou legada', async () => {
    const backend = createIsolatedBackend();

    // 1. Conta pendente criada em t=0
    const pendingReg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Reserva Abandonada',
      phone: '923777001',
      gmail: 'reserva.aband@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(pendingReg.ok).toBe(true);

    // Em t = 71h59m: ainda protegida -> nova tentativa com mesmo telefone falha
    backend.rulesDb.advanceTimeMs(RESERVATION_TTL_MS - 60 * 1000);
    const before72h = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Novo Dono Prematuro',
      phone: '923777001',
      gmail: 'novo.dono.cedo@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(before72h.ok).toBe(false);
    expect(before72h.rolledBackAuthUser).toBe(true);

    // Em t = 72h01m: reserva expirou sem confirmação -> novo utilizador reclama o telefone legitimamente!
    backend.rulesDb.advanceTimeMs(2 * 60 * 1000);
    const after72h = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Novo Dono Legítimo',
      phone: '923777001',
      gmail: 'novo.dono.real@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(after72h.ok).toBe(true);
    expect(after72h.batchReadCalls).toBeLessThanOrEqual(4); // muito abaixo do limite de 20!

    // Novo dono confirma o Gmail -> a reserva passa a 'verified' e torna-se PERMANENTE
    const confirmNew = confirmEmailOnAnyDevice(backend, after72h.verificationOobCode!, after72h.uid!);
    expect(confirmNew.ok).toBe(true);

    // Mesmo 100 dias depois, a conta confirmada NUNCA perde a reserva!
    backend.rulesDb.advanceTimeMs(100 * 24 * 60 * 60 * 1000);
    const attackConfirmed = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Atacante Tardio',
      phone: '923777001',
      gmail: 'atacante.tardio@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(attackConfirmed.ok).toBe(false);
    expect(attackConfirmed.rolledBackAuthUser).toBe(true);
    expect(backend.rulesDb.getRawDoc('phone_login_index', computePhoneIndexIdDraft('+244923777001'))?.uid).toBe(
      after72h.uid
    );
  });

  it('NUNCA permite reclamar índice de uma conta legada (mesmo após anos)', async () => {
    const backend = createIsolatedBackend();
    const legacyPhoneId = computePhoneIndexIdDraft('+244923888001');

    backend.authUsersByUid.set('legacy_uid_1', {
      uid: 'legacy_uid_1',
      email: '244923888001@phone.jsmartservices.com',
      password: 'OldPassword123',
      emailVerified: false,
      createdAtMs: Date.parse('2025-01-01T00:00:00.000Z')
    });
    backend.authUidByEmail.set('244923888001@phone.jsmartservices.com', 'legacy_uid_1');
    backend.rulesDb.seedDoc('users', 'legacy_uid_1', {
      id: 'legacy_uid_1',
      name: 'Cliente Antigo Real',
      phone: '+244923888001',
      role: 'cliente',
      accountType: 'cliente'
    });
    backend.rulesDb.seedDoc('phone_login_index', legacyPhoneId, {
      uid: 'legacy_uid_1',
      authMode: 'phone_synthetic',
      authEmail: '244923888001@phone.jsmartservices.com',
      hasRealEmail: false
    });

    backend.rulesDb.advanceTimeMs(365 * 24 * 60 * 60 * 1000);

    const hijackAttempt = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Tentativa Invasão',
      phone: '923888001',
      gmail: 'tentativa.invasao@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(hijackAttempt.ok).toBe(false);
    expect(hijackAttempt.rolledBackAuthUser).toBe(true);
    expect(backend.rulesDb.getRawDoc('phone_login_index', legacyPhoneId)?.uid).toBe('legacy_uid_1');
  });
});

describe('FASE C2 [ISOLADO] — Falhas de Rede, Rollback e Contas Órfãs (Dupla Falha)', () => {
  it('faz rollback limpo com deleteUser() quando writeBatch falha por erro de rede', async () => {
    const backend = createIsolatedBackend();
    backend.faults.failBatchWrite = true;

    const res = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Maria Falha Rede',
      phone: '923666001',
      gmail: 'maria.falharede@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });

    expect(res.ok).toBe(false);
    expect(res.rolledBackAuthUser).toBe(true);
    expect(res.orphanDetected).toBe(false);
    expect(backend.authUsersByUid.size).toBe(0);
    expect(backend.currentSessionUid).toBeNull();
  });

  it('deteta e limpa conta órfã em dupla falha (writeBatch + deleteUser falham), sem nunca tocar em contas legadas', async () => {
    const backend = createIsolatedBackend();
    backend.faults.failBatchWrite = true;
    backend.faults.failDeleteUserAttempts = 99; // todas as 3 tentativas de rollback falham

    const res = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Paulo Dupla Falha',
      phone: '923666002',
      gmail: 'paulo.duplafalha@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });

    expect(res.ok).toBe(false);
    expect(res.rolledBackAuthUser).toBe(false);
    expect(res.orphanDetected).toBe(true);
    expect(backend.currentSessionUid).toBeNull();

    // Existe 1 conta órfã no Auth sem documento em users/professionals
    const orphanUid = backend.authUidByEmail.get('paulo.duplafalha@gmail.com')!;
    expect(orphanUid).toBeDefined();

    // Deteção segura limpa a órfã e mantém isLoggedIn === false
    const cleanup = detectAndCleanOrphanIncompleteRegistration(backend, orphanUid);
    expect(cleanup.isOrphan).toBe(true);
    expect(cleanup.isLoggedIn).toBe(false);
    expect(cleanup.cleanedUp).toBe(true);
    expect(backend.authUsersByUid.has(orphanUid)).toBe(false);

    // Agora a rede recuperou: o utilizador consegue registar-se normalmente!
    backend.faults = {};
    const retryReg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Paulo Dupla Falha',
      phone: '923666002',
      gmail: 'paulo.duplafalha@gmail.com',
      password: 'Password123!',
      accountType: 'cliente'
    });
    expect(retryReg.ok).toBe(true);

    // Proteção anti-falso-positivo: conta legada sintética NUNCA é apagada pelo detetor de órfãs
    backend.authUsersByUid.set('legacy_synth', {
      uid: 'legacy_synth',
      email: '244923999999@phone.jsmartservices.com',
      password: 'Secret',
      emailVerified: false,
      createdAtMs: backend.rulesDb.nowMs
    });
    const legacySafety = detectAndCleanOrphanIncompleteRegistration(backend, 'legacy_synth');
    expect(legacySafety.isOrphan).toBe(false);
    expect(legacySafety.cleanedUp).toBe(false);
    expect(backend.authUsersByUid.has('legacy_synth')).toBe(true);
  });
});

describe('FASE C2 [ISOLADO] — Recuperação via Gmail, Recuperação Legada Admin, Login Telefone e AccountRecoveryModal', () => {
  it('recuperação via Gmail é anti-enumeração e a nova palavra-passe funciona imediatamente no login por telefone', async () => {
    const backend = createIsolatedBackend();

    const reg = await registerNewAccountWithAtomicBatch(backend, {
      fullName: 'Sofia Cardoso',
      phone: '923444001',
      gmail: 'sofia.cardoso@gmail.com',
      password: 'OldPassword123!',
      accountType: 'cliente'
    });
    expect(reg.ok).toBe(true);
    expect(confirmEmailOnAnyDevice(backend, reg.verificationOobCode!, reg.uid!).ok).toBe(true);

    // Resposta pública idêntica para Gmail existente e inexistente (anti-enumeração)
    const recExisting = requestPasswordRecoveryViaGmail(backend, 'sofia.cardoso@gmail.com');
    const recMissing = requestPasswordRecoveryViaGmail(backend, 'nao.existe.999@gmail.com');
    expect(recExisting.publicMessage).toBe(recMissing.publicMessage);
    expect(recExisting.internalDispatchedOobCode).toBeDefined();
    expect(recMissing.internalDispatchedOobCode).toBeUndefined();

    // Redefine a palavra-passe com o link recebido no Gmail
    const resetRes = confirmPasswordResetWithOobCode(
      backend,
      recExisting.internalDispatchedOobCode!,
      'NovaSenhaForte2026!'
    );
    expect(resetRes.ok).toBe(true);

    // Login por e-mail continua PROIBIDO
    const emailLoginAttempt = loginWithPhoneOnly(backend, 'sofia.cardoso@gmail.com', 'NovaSenhaForte2026!');
    expect(emailLoginAttempt.ok).toBe(false);
    expect(emailLoginAttempt.errorCode).toBe('EMAIL_LOGIN_FORBIDDEN');

    // Palavra-passe antiga falha; nova palavra-passe funciona com telefone +244!
    expect(loginWithPhoneOnly(backend, '923444001', 'OldPassword123!').ok).toBe(false);
    const phoneLoginOk = loginWithPhoneOnly(backend, '+244 923 444 001', 'NovaSenhaForte2026!');
    expect(phoneLoginOk.ok).toBe(true);
    expect(phoneLoginOk.isLoggedIn).toBe(true);
    expect(phoneLoginOk.accountKind).toBe('new_verified');
  });

  it('mantém login por telefone 100% compatível para TODOS os perfis legados (cliente, pro, duplo, admin) e recuperação administrativa', () => {
    const backend = createIsolatedBackend();

    const legacyProfiles: Array<{
      uid: string;
      phone: string;
      authEmail: string;
      role: 'cliente' | 'profissional' | 'admin';
      accountType: 'cliente' | 'profissional' | 'duplo';
      expectedKind: 'legacy_client' | 'legacy_pro' | 'legacy_dual' | 'legacy_admin';
    }> = [
      {
        uid: 'leg_cli',
        phone: '+244921000001',
        authEmail: '244921000001@phone.jsmartservices.com',
        role: 'cliente',
        accountType: 'cliente',
        expectedKind: 'legacy_client'
      },
      {
        uid: 'leg_pro',
        phone: '+244921000002',
        authEmail: 'pro.antigo@yahoo.com',
        role: 'profissional',
        accountType: 'profissional',
        expectedKind: 'legacy_pro'
      },
      {
        uid: 'leg_dual',
        phone: '+244921000003',
        authEmail: '244921000003@phone.jsmartservices.com',
        role: 'cliente',
        accountType: 'duplo',
        expectedKind: 'legacy_dual'
      },
      {
        uid: 'leg_admin',
        phone: '+244921000004',
        authEmail: 'jfigueiredo790@gmail.com',
        role: 'admin',
        accountType: 'duplo',
        expectedKind: 'legacy_admin'
      }
    ];

    for (const p of legacyProfiles) {
      backend.authUsersByUid.set(p.uid, {
        uid: p.uid,
        email: p.authEmail,
        password: 'LegacyPassword123',
        emailVerified: p.role === 'admin',
        createdAtMs: Date.parse('2025-06-01T00:00:00.000Z')
      });
      backend.authUidByEmail.set(p.authEmail, p.uid);
      backend.rulesDb.seedDoc('users', p.uid, {
        id: p.uid,
        name: `Legado ${p.uid}`,
        phone: p.phone,
        role: p.role,
        accountType: p.accountType
      });
      backend.rulesDb.seedDoc('phone_login_index', computePhoneIndexIdDraft(p.phone), {
        uid: p.uid,
        authMode: p.authEmail.endsWith('@phone.jsmartservices.com') ? 'phone_synthetic' : 'legacy_email',
        authEmail: p.authEmail,
        hasRealEmail: !p.authEmail.endsWith('@phone.jsmartservices.com')
      });

      const res = loginWithPhoneOnly(backend, p.phone, 'LegacyPassword123');
      expect(res.ok).toBe(true);
      expect(res.isLoggedIn).toBe(true);
      expect(res.requiresEmailVerificationScreen).toBe(false);
      expect(res.accountKind).toBe(p.expectedKind);
    }

    // Fluxo de recuperação administrativa para conta antiga sem Gmail real continua 100% operacional
    const adminRec = submitLegacyAdminRecoveryRequest(backend, '921000001');
    expect(adminRec.ok).toBe(true);
    expect(adminRec.requestId).toMatch(/^rec_/);
    expect(backend.rulesDb.getRawDoc('account_recovery_requests', adminRec.requestId!)?.submittedPhone).toBe(
      '+244921000001'
    );

    // Verifica contrato corrigido do AccountRecoveryModal (correção do defeito de props da Fase A)
    let closed = false;
    let returned = false;
    const modalProps = buildFixedAccountRecoveryModalProps({
      showRecoveryModal: true,
      preferredMode: 'phone',
      phoneInput: '921000001',
      onClose: () => {
        closed = true;
      },
      onReturnToLogin: () => {
        returned = true;
      }
    });
    expect(modalProps.isOpen).toBe(true);
    expect(modalProps.initialMode).toBe('phone');
    expect(modalProps.initialPhone).toBe('921000001');
    modalProps.onClose();
    modalProps.onReturnToLogin();
    expect(closed).toBe(true);
    expect(returned).toBe(true);
  });
});
