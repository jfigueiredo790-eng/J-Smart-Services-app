import React, { useState, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { CategoryMultiSelect } from './CategoryMultiSelect';
import { UserRole, AccountType, ANGOLA_PROVINCES, User, ProfessionalProfile } from '../types';
import { compressImageFile } from '../utils/imageUtils';
import {
  ANGOLA_COUNTRY_CODE,
  ANGOLA_PHONE_NATIONAL_LENGTH,
  INVALID_ANGOLA_PHONE_MESSAGE,
  buildFullAngolaPhone,
  extractAngolaNineDigits,
  isOfficialAdminPhone,
  sanitizeAngolaPhoneDigitsInput,
  validateStrictAngolaPhone
} from '../utils/phoneAuthUtils';
import { UserAvatar } from './UserAvatar';
import { isWithinChristmasCampaign, POST_CAMPAIGN_TRIAL_DAYS } from '../utils/planUtils';
import { validatePersonalFullName, validateStrictGmail } from '../utils/gmailRegistrationUtils';
import { AccountRecoveryModal } from './AccountRecoveryModal';
import { 
  X, 
  User as UserIcon, 
  Briefcase, 
  Lock, 
  ArrowRight, 
  CheckCircle2, 
  ArrowRightLeft, 
  Crown, 
  Phone, 
  Mail, 
  ShieldCheck, 
  MapPin, 
  AlertCircle, 
  Camera, 
  Image, 
  Eye, 
  EyeOff, 
  KeyRound, 
  HelpCircle
} from 'lucide-react';

interface AuthModalProps {
  onClose: () => void;
  initialRole?: UserRole;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onClose, initialRole = 'cliente' }) => {
  const { 
    registerUserAsync, 
    loginUserWithCredentialsAsync,
    loginAdminWithGoogleAsync,
    categories, 
    isLoggedIn,
    subscriptionsEnabled
  } = useApp();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [recoveryType, setRecoveryType] = useState<'password' | 'phone'>('password');
  const [accountType, setAccountType] = useState<AccountType>('cliente');
  const [role, setRole] = useState<UserRole>(initialRole);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showAdminGoogleShortcut, setShowAdminGoogleShortcut] = useState(false);

  // One-time optional legacy email binding (shown ONLY if an unindexed legacy account fails first phone login)
  const [showLegacyLinkHelper, setShowLegacyLinkHelper] = useState(false);
  const [legacyMigrationEmail, setLegacyMigrationEmail] = useState('');

  // Auto-switch mode to register if opened via share/register link
  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const hash = window.location.hash || '';
      if (
        params.get('register') === 'true' || 
        params.get('mode') === 'register' || 
        params.get('ref') || 
        params.get('invite') || 
        params.get('reg') === 'true' ||
        hash.includes('register')
      ) {
        setMode('register');
      }
      if (params.get('type') === 'duplo') {
        setAccountType('duplo');
        setRole('profissional');
      } else if (params.get('role') === 'profissional' || params.get('type') === 'profissional') {
        setAccountType('profissional');
        setRole('profissional');
      }
    }
  }, []);

  // Form Fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState<'masculino' | 'feminino'>('masculino');
  const [password, setPassword] = useState('');
  const [province, setProvince] = useState('Luanda');
  const [address, setAddress] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string>('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [experienceYears, setExperienceYears] = useState<number>(2);
  const [authError, setAuthError] = useState('');
  const [successInfo, setSuccessInfo] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        const compressed = await compressImageFile(file, 600, 0.82);
        setAvatarUrl(compressed);
      } catch (err) {
        console.error('Error compressing image:', err);
        setAuthError('Erro ao carregar a imagem da galeria. Tente outra foto.');
      }
    }
  };

  const isProRequired = accountType === 'profissional' || accountType === 'duplo';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setSuccessInfo('');

    if (mode === 'login') {
      const fullPhone = buildFullAngolaPhone(phone);
      const validatedPhone = validateStrictAngolaPhone(fullPhone);
      if (!validatedPhone.isValid) {
        setAuthError(validatedPhone.error || INVALID_ANGOLA_PHONE_MESSAGE);
        return;
      }
      if (!password) {
        setAuthError('Por favor introduza a sua palavra-passe.');
        return;
      }

      setIsSubmitting(true);
      const emergencyLoginTimer = setTimeout(() => setIsSubmitting(false), 8000);

      try {
        const res = await loginUserWithCredentialsAsync(
          validatedPhone.e164,
          password,
          role,
          showLegacyLinkHelper && legacyMigrationEmail.trim()
            ? { legacyEmail: legacyMigrationEmail.trim() }
            : undefined
        );
        clearTimeout(emergencyLoginTimer);

        if (res.success) {
          onClose();
        } else {
          setAuthError(res.message);
          if (res.suggestLegacyMigration) {
            setShowLegacyLinkHelper(true);
          }
          if (isOfficialAdminPhone(validatedPhone.e164)) {
            setShowAdminGoogleShortcut(true);
          }
        }
      } catch {
        clearTimeout(emergencyLoginTimer);
        setAuthError('Ocorreu um erro ao iniciar sessão. Por favor verifique a sua ligação e tente novamente.');
      } finally {
        setIsSubmitting(false);
      }
    } else if (mode === 'register') {
      // Registration form validations (Nome pessoal, Telefone +244XXXXXXXXX e Gmail @gmail.com obrigatórios; sem BI)
      const nameValidation = validatePersonalFullName(name);
      if (!nameValidation.valid) {
        setAuthError(nameValidation.errorMessage || 'Por favor preencha corretamente o seu Nome Completo.');
        return;
      }
      if (!province) {
        setAuthError('Por favor escolha a Província onde vive.');
        return;
      }
      const fullPhone = buildFullAngolaPhone(phone);
      const validatedPhone = validateStrictAngolaPhone(fullPhone);
      if (!validatedPhone.isValid) {
        setAuthError(validatedPhone.error || INVALID_ANGOLA_PHONE_MESSAGE);
        return;
      }
      const gmailValidation = validateStrictGmail(email);
      if (!gmailValidation.valid) {
        setAuthError(gmailValidation.errorMessage || 'Introduza um endereço Gmail válido terminado em @gmail.com.');
        return;
      }
      if (!password.trim() || password.length < 6) {
        setAuthError('A palavra-passe deve conter pelo menos 6 caracteres.');
        return;
      }
      if (isProRequired && selectedCategories.length === 0) {
        setAuthError('Por favor seleccione pelo menos uma Área de Actuação (Trabalho/Profissão).');
        return;
      }
      if (!address.trim()) {
        setAuthError('Por favor introduza o Endereço onde vive.');
        return;
      }

      const targetRole: UserRole = accountType === 'profissional' ? 'profissional' : 'cliente';

      const activeCatNames = selectedCategories
        .map(cId => categories.find(c => c.id === cId)?.name)
        .filter(Boolean)
        .join(', ');

      const proData = isProRequired ? {
        categories: selectedCategories,
        bio: 'Profissional qualificado em ' + (activeCatNames || 'prestação de serviços'),
        experienceYears: Math.max(0, Number(experienceYears) || 0),
        experienceVerified: false,
        hourlyRateKz: 15000,
        address: address.trim(),
        documentType: 'Bilhete de Identidade',
        documentNumber: '',
        rating: 5.0,
        reviewCount: 0,
        completedJobs: 0,
        portfolioImages: [],
        status: 'disponivel' as const,
        plan: 'gratuito' as const,
        planActivatedAt: new Date().toISOString(),
        trialStartDate: new Date().toISOString(),
        subscriptionPlan: 'free_trial' as const
      } : {};

      const newUser: Partial<User & ProfessionalProfile> = {
        name: nameValidation.normalizedName,
        email: gmailValidation.normalizedEmail,
        emailCanonical: gmailValidation.canonicalEmail,
        phone: validatedPhone.e164,
        phoneE164: validatedPhone.e164,
        gender,
        role: targetRole,
        accountType,
        province,
        address: address.trim(),
        documentNumber: '',
        categories: selectedCategories,
        avatar: avatarUrl || '',
        verified: false,
        createdAt: new Date().toISOString(),
        ...proData
      };

      setIsSubmitting(true);
      const emergencyRegTimer = setTimeout(() => setIsSubmitting(false), 12000);

      try {
        const res = await registerUserAsync(newUser, password.trim());
        clearTimeout(emergencyRegTimer);

        if (res.success) {
          onClose();
        } else {
          setAuthError(res.message);
        }
      } catch {
        clearTimeout(emergencyRegTimer);
        setAuthError('Ocorreu um erro no registo. Por favor tente novamente.');
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  if (showRecoveryModal) {
    return (
      <AccountRecoveryModal
        isOpen={true}
        initialMode={recoveryType}
        initialPhone={phone ? buildFullAngolaPhone(phone) : ''}
        onClose={() => setShowRecoveryModal(false)}
        onReturnToLogin={(recoveredPhone) => {
          setShowRecoveryModal(false);
          setMode('login');
          if (recoveredPhone) {
            setPhone(extractAngolaNineDigits(recoveredPhone));
          }
        }}
      />
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border border-slate-200 max-h-[92vh] overflow-y-auto">
        
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="bg-emerald-600 text-white w-9 h-9 rounded-xl font-black text-base flex items-center justify-center shadow-sm">
                J
              </div>
              <div>
                <h2 className="font-extrabold text-slate-900 text-base leading-tight">J Smart Services</h2>
                <p className="text-xs text-slate-500">Acesse a sua conta em Angola 🇦🇴</p>
              </div>
            </div>
            {isLoggedIn ? (
              <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-full transition-colors">
                <X className="w-5 h-5" />
              </button>
            ) : (
              <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-full transition-colors" title="Fechar">
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Mode Selector (Login vs Criar Conta) */}
          <div className="flex bg-slate-100 p-1 rounded-2xl my-4">
            <button
              type="button"
              onClick={() => { setMode('login'); setAuthError(''); setSuccessInfo(''); setShowLegacyLinkHelper(false); }}
              className={`flex-1 py-2.5 text-xs font-extrabold rounded-xl transition-all ${
                mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setAuthError(''); setSuccessInfo(''); setShowLegacyLinkHelper(false); }}
              className={`flex-1 py-2.5 text-xs font-extrabold rounded-xl transition-all ${
                mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              Criar conta
            </button>
          </div>

          {/* Auth Error Banner */}
          {authError && (
            <div className="bg-rose-50 border border-rose-200 p-3 rounded-2xl mb-4 space-y-2.5 text-xs text-rose-800 font-medium">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
              {showAdminGoogleShortcut && mode === 'login' && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={async () => {
                    setAuthError('');
                    setIsSubmitting(true);
                    try {
                      const gRes = await loginAdminWithGoogleAsync();
                      if (gRes.success) {
                        onClose();
                      } else {
                        setAuthError(gRes.message);
                      }
                    } finally {
                      setIsSubmitting(false);
                    }
                  }}
                  className="w-full bg-slate-900 hover:bg-emerald-700 text-white font-extrabold py-2.5 px-3 rounded-xl transition-all flex items-center justify-center gap-2 text-xs shadow-sm"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Entrar com Conta Google da Administração</span>
                </button>
              )}
            </div>
          )}

          {/* Success Banner */}
          {successInfo && (
            <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-2xl mb-4 flex items-start gap-2 text-xs text-emerald-800 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{successInfo}</span>
            </div>
          )}

          {/* Form for Login and Register */}
          <form onSubmit={handleSubmit} className="space-y-3.5">
            
            {/* ==================== LOGIN MODE (ÚNICA FORMA DE ENTRADA: TELEFONE +244 + PALAVRA-PASSE) ==================== */}
            {mode === 'login' && (
              <>
                {/* 1. Número de Telefone (+244XXXXXXXXX — aceita colar com ou sem +244) */}
                <div>
                  <label className="text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Número de telefone *</span>
                    </span>
                    <span className="text-[10px] text-emerald-600 font-extrabold">🇦🇴 {ANGOLA_COUNTRY_CODE} (9 dígitos)</span>
                  </label>
                  <div className="flex items-stretch rounded-xl border border-slate-200 bg-slate-50/50 focus-within:ring-2 focus-within:ring-emerald-500 focus-within:border-emerald-500 overflow-hidden">
                    <span className="inline-flex items-center px-3 bg-emerald-50 border-r border-slate-200 text-xs font-extrabold text-emerald-800 select-none shrink-0">
                      {ANGOLA_COUNTRY_CODE}
                    </span>
                    <input 
                      type="tel" 
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={14}
                      value={phone} 
                      onChange={(e) => {
                        setPhone(sanitizeAngolaPhoneDigitsInput(e.target.value));
                        if (authError) setAuthError('');
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.ctrlKey || e.metaKey || e.altKey ||
                          ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)
                        ) {
                          return;
                        }
                        if (!/^[0-9+]$/.test(e.key)) {
                          e.preventDefault();
                        }
                      }}
                      placeholder="923456789" 
                      className="w-full text-xs p-3 font-bold tracking-wider text-slate-900 bg-transparent focus:outline-none"
                      required
                    />
                    <span className={`inline-flex items-center pr-3 text-[10px] font-extrabold select-none shrink-0 ${
                      phone.length === ANGOLA_PHONE_NATIONAL_LENGTH ? 'text-emerald-600' : 'text-slate-400'
                    }`}>
                      {phone.length}/{ANGOLA_PHONE_NATIONAL_LENGTH}
                    </span>
                  </div>
                </div>

                {/* 2. Palavra-passe */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Palavra-passe *</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setRecoveryType('password');
                        setShowRecoveryModal(true);
                        setAuthError('');
                      }}
                      className="text-[11px] text-emerald-700 hover:text-emerald-800 font-bold transition-colors flex items-center gap-1"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>Esqueci a palavra-passe</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input 
                      type={showPassword ? 'text' : 'password'} 
                      autoComplete="current-password"
                      value={password} 
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Introduza a sua palavra-passe" 
                      className="w-full text-xs p-3 pr-10 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                      title={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Ligação única de conta antiga criada por e-mail (toggle local sem enumeração de números no servidor) */}
                {showLegacyLinkHelper ? (
                  <div className="bg-amber-50 border border-amber-200 p-3 rounded-2xl space-y-2">
                    <div className="flex items-start justify-between gap-2 text-[11px] text-amber-900 font-semibold">
                      <div className="flex items-start gap-2">
                        <HelpCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          Conta antiga criada com e-mail antes desta atualização? Indique o seu e-mail antigo <strong>apenas uma vez</strong> para associá-lo automaticamente ao seu telefone.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setShowLegacyLinkHelper(false); setLegacyMigrationEmail(''); }}
                        className="text-amber-700 hover:text-amber-950 font-bold text-[10px] shrink-0"
                      >
                        Ocultar
                      </button>
                    </div>
                    <input
                      type="email"
                      value={legacyMigrationEmail}
                      onChange={(e) => setLegacyMigrationEmail(e.target.value)}
                      placeholder="E-mail da conta antiga (opcional — apenas 1 vez)"
                      className="w-full text-xs p-2.5 rounded-xl border border-amber-300 bg-white font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                ) : (
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => setShowLegacyLinkHelper(true)}
                      className="text-[11px] text-slate-500 hover:text-emerald-700 font-semibold transition-colors underline underline-offset-2"
                    >
                      Conta antiga criada com e-mail? Associar ao telefone (1 única vez)
                    </button>
                  </div>
                )}

                <div className="bg-emerald-50/80 p-3 rounded-2xl border border-emerald-200 text-[11px] text-emerald-950 font-medium flex items-start gap-2 leading-relaxed">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>Entre apenas com o seu número de telefone (+244) e palavra-passe. O sistema reconhece automaticamente a sua conta (Cliente, Profissional ou Administração).</span>
                </div>
              </>
            )}

            {/* ==================== REGISTER MODE ==================== */}
            {mode === 'register' && (
              <>
                {/* 1. Escolher o Tipo de Conta */}
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2 flex items-center justify-between">
                    <span>1. Escolha o Tipo de Conta</span>
                    <span className="text-[10px] text-emerald-600 font-extrabold lowercase">(Angola 🇦🇴)</span>
                  </label>

                  <div className="space-y-2">
                    {/* Option 1: Conta Cliente */}
                    <button
                      type="button"
                      onClick={() => { setAccountType('cliente'); setRole('cliente'); }}
                      className={`w-full p-3 rounded-2xl border text-left flex items-start gap-3 transition-all ${
                        accountType === 'cliente' 
                          ? 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold shadow-sm ring-1 ring-emerald-500' 
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <div className={`p-2 rounded-xl mt-0.5 ${accountType === 'cliente' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                        <UserIcon className="w-4 h-4" />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-extrabold text-slate-900">👤 Conta Cliente</p>
                          <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-bold">Pedir Serviços</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">Para procurar, solicitar orçamentos e contratar serviços.</p>
                      </div>
                    </button>

                    {/* Option 2: Conta Profissional */}
                    <button
                      type="button"
                      onClick={() => { setAccountType('profissional'); setRole('profissional'); }}
                      className={`w-full p-3 rounded-2xl border text-left flex items-start gap-3 transition-all ${
                        accountType === 'profissional' 
                          ? 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold shadow-sm ring-1 ring-emerald-500' 
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <div className={`p-2 rounded-xl mt-0.5 ${accountType === 'profissional' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                        <Briefcase className="w-4 h-4" />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-extrabold text-slate-900">🛠️ Conta Profissional</p>
                          <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">Prestar Trabalhos</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">Para artesãos, técnicos e prestadores de serviços.</p>
                      </div>
                    </button>

                    {/* Option 3: Conta Dupla */}
                    <button
                      type="button"
                      onClick={() => { setAccountType('duplo'); setRole('cliente'); }}
                      className={`w-full p-3 rounded-2xl border text-left flex items-start gap-3 transition-all ${
                        accountType === 'duplo' 
                          ? 'bg-emerald-50/90 border-emerald-500 text-emerald-950 font-bold shadow-md ring-2 ring-emerald-500' 
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <div className={`p-2 rounded-xl mt-0.5 ${accountType === 'duplo' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                        <ArrowRightLeft className="w-4 h-4" />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                            🔄 Conta Dupla (2 em 1)
                            <Crown className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                          </p>
                          <span className="text-[10px] bg-emerald-600 text-white px-2 py-0.5 rounded-full font-black">Cliente + Pro</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">Pedir serviços E prestar trabalhos com a mesma conta.</p>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Hidden file input for Gallery photo picker */}
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  accept="image/*" 
                  onChange={handleImageUpload} 
                  className="hidden" 
                />

                {/* Foto de Perfil (Galeria) */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Camera className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Foto de Perfil (Abrir Galeria)</span>
                    </span>
                    <span className="text-[10px] text-slate-400 font-medium">(Opcional)</span>
                  </label>

                  <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-2xl border border-slate-200">
                    <UserAvatar 
                      src={avatarUrl} 
                      name={name || 'Novo Utilizador'} 
                      sizeClassName="w-12 h-12"
                      roundedClassName="rounded-xl"
                      role={role}
                      className="shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs px-3 py-2 rounded-xl transition-all shadow-sm flex items-center gap-1.5"
                      >
                        <Image className="w-3.5 h-3.5" />
                        <span>Escolher Foto da Galeria</span>
                      </button>
                      <p className="text-[10px] text-slate-500 mt-1">Toque para abrir a galeria do seu dispositivo.</p>
                    </div>
                  </div>
                </div>

                {/* 2. Nome Completo */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                    <span>Nome Completo *</span>
                  </label>
                  <input 
                    type="text" 
                    value={name} 
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex: Mateus Agostinho" 
                    className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                {/* Género */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <UserIcon className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Género *</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setGender('masculino')}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-2 ${
                        gender === 'masculino'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span>👨 Masculino</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setGender('feminino')}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-2 ${
                        gender === 'feminino'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span>👩 Feminino</span>
                    </button>
                  </div>
                </div>

                {/* 3. Província onde vive */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>Província onde vive *</span>
                  </label>
                  <select 
                    value={province} 
                    onChange={(e) => setProvince(e.target.value)}
                    className="w-full text-xs p-3 rounded-xl border border-slate-200 font-bold focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white text-slate-900"
                  >
                    {ANGOLA_PROVINCES.map(p => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>

                {/* 4. Número de Telefone (OBRIGATÓRIO: +244XXXXXXXXX) */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Número de Telefone *</span>
                    </span>
                    <span className="text-[10px] text-emerald-600 font-extrabold">🇦🇴 {ANGOLA_COUNTRY_CODE} (9 dígitos)</span>
                  </label>
                  <div className="flex items-stretch rounded-xl border border-slate-200 bg-white focus-within:ring-2 focus-within:ring-emerald-500 focus-within:border-emerald-500 overflow-hidden">
                    <span className="inline-flex items-center px-3 bg-emerald-50 border-r border-slate-200 text-xs font-extrabold text-emerald-800 select-none shrink-0">
                      {ANGOLA_COUNTRY_CODE}
                    </span>
                    <input 
                      type="tel" 
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={ANGOLA_PHONE_NATIONAL_LENGTH}
                      value={phone} 
                      onChange={(e) => {
                        setPhone(sanitizeAngolaPhoneDigitsInput(e.target.value));
                        if (authError) setAuthError('');
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.ctrlKey || e.metaKey || e.altKey ||
                          ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)
                        ) {
                          return;
                        }
                        if (!/^[0-9]$/.test(e.key)) {
                          e.preventDefault();
                        }
                      }}
                      placeholder="923456789" 
                      className="w-full text-xs p-3 font-bold tracking-wider text-slate-900 bg-transparent focus:outline-none"
                      required
                    />
                    <span className={`inline-flex items-center pr-3 text-[10px] font-extrabold select-none shrink-0 ${
                      phone.length === ANGOLA_PHONE_NATIONAL_LENGTH ? 'text-emerald-600' : 'text-slate-400'
                    }`}>
                      {phone.length}/{ANGOLA_PHONE_NATIONAL_LENGTH}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1">
                    Formato oficial de Angola: <strong>+244XXXXXXXXX</strong> (apenas 9 dígitos, sem espaços).
                  </p>
                </div>

                {/* 5. Palavra-passe de Registo (com Mostrar/Ocultar) */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Palavra-passe de Acesso *</span>
                  </label>
                  <div className="relative">
                    <input 
                      type={showPassword ? 'text' : 'password'} 
                      autoComplete="new-password"
                      value={password} 
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Crie a sua palavra-passe (mín. 6 caracteres)" 
                      className="w-full text-xs p-3 pr-10 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                      title={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                      className="absolute right-3 top-3 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* 6. Gmail (OBRIGATÓRIO para confirmação e recuperação — nunca usado para login) */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Gmail *</span>
                    </span>
                    <span className="text-[10px] text-emerald-700 font-extrabold">Obrigatório (@gmail.com)</span>
                  </label>
                  <input 
                    type="email" 
                    autoComplete="email"
                    value={email} 
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (authError) setAuthError('');
                    }}
                    placeholder="Ex: joaoalberto23@gmail.com" 
                    className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                  <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                    Enviaremos um link para confirmar a sua conta. O Gmail serve apenas para verificação e recuperação — o acesso continua a ser feito com o seu <strong>telefone (+244)</strong>.
                  </p>
                </div>

                {/* 7. Área de Actuação (Trabalho / Profissão) - Apenas para Profissional ou Conta Dupla */}
                {isProRequired && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Briefcase className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Área de Actuação (Trabalho / Profissão) *</span>
                        </span>
                      </label>
                      <CategoryMultiSelect
                        categories={categories}
                        selectedCategories={selectedCategories}
                        onChange={setSelectedCategories}
                        maxAllowed={7}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Anos de Experiência na Área *</span>
                        </span>
                        <span className="text-[10px] text-slate-500 font-bold bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                          ⚪ Inicialmente Não Verificada
                        </span>
                      </label>
                      <div className="relative">
                        <input 
                          type="number" 
                          min="0"
                          max="60"
                          value={experienceYears} 
                          onChange={(e) => {
                            const val = parseInt(e.target.value, 10);
                            setExperienceYears(isNaN(val) ? 0 : Math.max(0, val));
                          }}
                          placeholder="Ex: 5" 
                          className="w-full text-xs p-3 rounded-xl border border-slate-200 font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                          required={isProRequired}
                        />
                        <span className="absolute right-3.5 top-3 text-xs font-bold text-slate-400">anos</span>
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                        Informe quantos anos de experiência possui na sua área de atuação. A verificação (✅) é confirmada pelo Administrador após validação de comprovativos.
                      </p>
                    </div>
                  </div>
                )}

                {/* 8. Endereço onde vive */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>Endereço onde vive *</span>
                  </label>
                  <input 
                    type="text" 
                    value={address} 
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Ex: Bairro Talatona, Rua 12, Ponto de referência" 
                    className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    required
                  />
                </div>

                {isProRequired && (
                  <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-2xl text-[11px] text-emerald-900 font-bold space-y-1">
                    <div className="flex items-center gap-1.5 text-emerald-700 font-black">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                      <span>
                        {!subscriptionsEnabled
                          ? 'Aprovação Automática & Acesso 100% Gratuito'
                          : isWithinChristmasCampaign()
                          ? 'Campanha Especial de Natal — Grátis até 31/01/2027 (+14 dias em Fevereiro)'
                          : `Aprovação Automática & ${POST_CAMPAIGN_TRIAL_DAYS} Dias Gratuitos Corridos`}
                      </span>
                    </div>
                    <p className="text-slate-600 text-[10px] font-medium leading-relaxed">
                      {!subscriptionsEnabled
                        ? 'O seu perfil profissional fica ativo imediatamente e 100% gratuito, sem subscrição obrigatória nem taxas de adesão.'
                        : isWithinChristmasCampaign()
                        ? `O seu perfil profissional fica ativo imediatamente e 100% gratuito durante Novembro, Dezembro e Janeiro (até 31/01/2027), seguido de +${POST_CAMPAIGN_TRIAL_DAYS} dias grátis a partir de 01/02/2027.`
                        : `O seu perfil profissional fica ativo imediatamente com ${POST_CAMPAIGN_TRIAL_DAYS} dias corridos gratuitos a partir da ativação (1 período gratuito por conta, sem reinício).`}
                    </p>
                  </div>
                )}
              </>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className={`w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold py-3.5 rounded-xl transition-all shadow-md shadow-emerald-600/20 flex items-center justify-center gap-2 text-xs mt-3 ${
                isSubmitting ? 'opacity-70 cursor-not-allowed' : ''
              }`}
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>A autenticar...</span>
                </>
              ) : (
                <>
                  <span>{mode === 'login' ? 'Entrar' : 'Criar Conta'}</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            {/* Toggle Footer link */}
            <div className="pt-3 text-center border-t border-slate-100 mt-3 text-xs">
              {mode === 'login' ? (
                <p className="text-slate-500 text-xs">
                  Não tem uma conta?{' '}
                  <button
                    type="button"
                    onClick={() => { setMode('register'); setAuthError(''); setShowLegacyLinkHelper(false); }}
                    className="text-emerald-700 hover:text-emerald-800 font-black hover:underline"
                  >
                    Criar conta
                  </button>
                </p>
              ) : (
                <p className="text-slate-500 text-xs">
                  Já possui uma conta?{' '}
                  <button
                    type="button"
                    onClick={() => { setMode('login'); setAuthError(''); setShowLegacyLinkHelper(false); }}
                    className="text-emerald-700 hover:text-emerald-800 font-black hover:underline"
                  >
                    Entrar
                  </button>
                </p>
              )}
            </div>

          </form>

        </div>
      </div>
  );
};
