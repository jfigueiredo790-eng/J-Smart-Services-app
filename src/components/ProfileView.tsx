import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { HelpSupportModal } from './HelpSupportModal';
import { CategoryMultiSelect } from './CategoryMultiSelect';
import { UserAvatar } from './UserAvatar';
import { ANGOLA_PROVINCES, UserRole, AccountType } from '../types';
import { uploadProfilePhotoToStorage } from '../utils/imageUtils';
import {
  ANGOLA_COUNTRY_CODE,
  ANGOLA_PHONE_NATIONAL_LENGTH,
  INVALID_ANGOLA_PHONE_MESSAGE,
  areSamePhoneNumber,
  buildFullAngolaPhone,
  extractAngolaNineDigits,
  isOfficialAdminPhone,
  sanitizeAngolaPhoneDigitsInput,
  validateStrictAngolaPhone
} from '../utils/phoneAuthUtils';
import { isWithinChristmasCampaign, POST_CAMPAIGN_TRIAL_DAYS } from '../utils/planUtils';
import { 
  User as UserIcon, 
  ShieldCheck, 
  MapPin, 
  Phone, 
  Mail, 
  CheckCircle2, 
  CheckCircle,
  AlertCircle,
  Briefcase, 
  FileText, 
  Award, 
  Save, 
  RefreshCw,
  LogOut,
  Sliders,
  HelpCircle,
  PhoneCall,
  Star,
  Bookmark,
  ToggleLeft,
  ToggleRight,
  Sparkles,
  Zap,
  ArrowRightLeft,
  Crown,
  Camera,
  Image,
  Upload,
  Lock,
  Eye,
  EyeOff
} from 'lucide-react';

export const ProfileView: React.FC = () => {
  const { 
    currentUser, 
    userRole, 
    updateUserProfile, 
    resetDemoData, 
    switchRole, 
    logoutUser, 
    categories, 
    allUsers,
    professionals, 
    requests, 
    setActiveTab, 
    setIsRulesModalOpen,
    forceSyncWithFirestore,
    isSyncing,
    syncStatus,
    lastSyncTimestamp,
    activateProfessionalProfileAsync,
    subscriptionsEnabled
  } = useApp();

  const [profileSyncToast, setProfileSyncToast] = useState<string | null>(null);

  const handleProfileSync = async () => {
    if (isSyncing) return;
    const res = await forceSyncWithFirestore();
    setProfileSyncToast(res.message);
    setTimeout(() => setProfileSyncToast(null), 4000);
  };

  const [name, setName] = useState(currentUser.name);
  const [phoneDigits, setPhoneDigits] = useState(() => extractAngolaNineDigits(currentUser.phone));
  const [phoneError, setPhoneError] = useState('');
  const [gender, setGender] = useState<'masculino' | 'feminino'>(currentUser.gender || 'masculino');
  const [email, setEmail] = useState(currentUser.email);
  const [province, setProvince] = useState(currentUser.province || 'Luanda');
  const [documentNumber, setDocumentNumber] = useState(currentUser.documentNumber || '');
  const [showBIDigits, setShowBIDigits] = useState(false);
  const [accountType, setAccountType] = useState<AccountType>(currentUser.accountType || 'duplo');
  const [bio, setBio] = useState('bio' in currentUser ? (currentUser as any).bio : 'Cliente ativo na plataforma J Smart Services Angola.');
  const [hourlyRateKz, setHourlyRateKz] = useState('hourlyRateKz' in currentUser ? (currentUser as any).hourlyRateKz : 15000);
  const [experienceYears, setExperienceYears] = useState<number>('experienceYears' in currentUser ? (Number((currentUser as any).experienceYears) >= 0 ? Number((currentUser as any).experienceYears) : 0) : 0);
  
  const initialCategories = 'categories' in currentUser && Array.isArray((currentUser as any).categories)
    ? (currentUser as any).categories
    : [];
  const [selectedCategories, setSelectedCategories] = useState<string[]>(initialCategories);

  const [savedSuccess, setSavedSuccess] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [photoFeedback, setPhotoFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [avatar, setAvatar] = useState(currentUser.avatar || '');
  const [showActivateProForm, setShowActivateProForm] = useState(false);
  const [activateCategories, setActivateCategories] = useState<string[]>([]);
  const [activateBio, setActivateBio] = useState('');
  const [activateExperienceYears, setActivateExperienceYears] = useState<number>(1);
  const [activateFeedback, setActivateFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isActivatingPro, setIsActivatingPro] = useState(false);

  const handleActivateProProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isActivatingPro) return;
    setActivateFeedback(null);
    if (activateCategories.length === 0) {
      setActivateFeedback({ type: 'error', message: 'Selecione pelo menos 1 categoria profissional.' });
      return;
    }
    setIsActivatingPro(true);
    try {
      const res = await activateProfessionalProfileAsync({
        categories: activateCategories,
        bio: activateBio.trim() || `Profissional disponível em ${currentUser.province || 'Angola'}.`,
        experienceYears: Math.max(0, Number(activateExperienceYears) || 0)
      });
      setActivateFeedback({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        setShowActivateProForm(false);
      }
    } finally {
      setIsActivatingPro(false);
    }
  };

  useEffect(() => {
    setName(currentUser.name);
    setPhoneDigits(extractAngolaNineDigits(currentUser.phone));
    setPhoneError('');
    setGender(currentUser.gender || 'masculino');
    setEmail(currentUser.email);
    setProvince(currentUser.province || 'Luanda');
    setDocumentNumber(currentUser.documentNumber || '');
    if (currentUser.accountType) {
      setAccountType(currentUser.accountType);
    }
    if ('bio' in currentUser && typeof (currentUser as any).bio === 'string') {
      setBio((currentUser as any).bio);
    }
    if ('hourlyRateKz' in currentUser && typeof (currentUser as any).hourlyRateKz === 'number') {
      setHourlyRateKz((currentUser as any).hourlyRateKz);
    }
    if ('experienceYears' in currentUser) {
      const exp = Number((currentUser as any).experienceYears);
      if (!Number.isNaN(exp) && exp >= 0) {
        setExperienceYears(exp);
      }
    }
    if ('categories' in currentUser && Array.isArray((currentUser as any).categories)) {
      setSelectedCategories((currentUser as any).categories);
    }
    if (currentUser.avatar) {
      setAvatar(currentUser.avatar);
    }
  }, [currentUser]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingPhoto(true);
    setPhotoFeedback(null);

    // Hard emergency timer: guarantees button is NEVER stuck on "A processar..."
    const emergencyTimer = setTimeout(() => {
      setIsUploadingPhoto(false);
    }, 4500);

    try {
      const uploadRes = await uploadProfilePhotoToStorage(file, currentUser.id || `user-${Date.now()}`);
      clearTimeout(emergencyTimer);

      if (uploadRes.success && uploadRes.url) {
        const finalUrl = uploadRes.url;
        setAvatar(finalUrl);
        updateUserProfile({ 
          avatar: finalUrl, 
          photoURL: finalUrl 
        });
        
        setPhotoFeedback({
          type: 'success',
          message: '✓ Fotografia de perfil alterada e guardada com sucesso!'
        });
        setSavedSuccess(true);
        setTimeout(() => {
          setPhotoFeedback(null);
          setSavedSuccess(false);
        }, 4000);
      } else {
        setPhotoFeedback({
          type: 'error',
          message: uploadRes.error || 'Não foi possível carregar esta fotografia. Tente outra imagem.'
        });
      }
    } catch (err: any) {
      clearTimeout(emergencyTimer);
      console.error('Erro ao processar imagem da galeria:', err);
      setPhotoFeedback({
        type: 'error',
        message: 'Erro ao processar a fotografia selecionada. Tente outra imagem.'
      });
    } finally {
      setIsUploadingPhoto(false);
      if (e.target) e.target.value = '';
    }
  };

  const isProAvailable = (currentUser as any).status !== 'ocupado';

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneError('');
    setProfileError('');
    setSavedSuccess(false);

    const fullPhone = buildFullAngolaPhone(phoneDigits);
    const validatedPhone = validateStrictAngolaPhone(fullPhone);
    if (!validatedPhone.isValid) {
      setPhoneError(validatedPhone.error || INVALID_ANGOLA_PHONE_MESSAGE);
      return;
    }

    const phoneChanged = !areSamePhoneNumber(currentUser.phone, validatedPhone.e164);
    if (phoneChanged) {
      if (currentUser.role !== 'admin' && isOfficialAdminPhone(validatedPhone.e164)) {
        setPhoneError('Este número de telefone pertence à conta oficial da plataforma.');
        return;
      }
      const hasDuplicate = [...allUsers, ...professionals].some(
        u => !u.isDeleted && u.id !== currentUser.id && areSamePhoneNumber(u.phone, validatedPhone.e164)
      );
      if (hasDuplicate) {
        setPhoneError('Este número de telefone já está associado a outra conta na plataforma.');
        return;
      }
    }

    const finalAvatar = avatar || currentUser.avatar || '';
    const isVerifiedGmailAccount = currentUser.emailVerificationRequired === true && currentUser.role !== 'admin';
    updateUserProfile(
      {
        name,
        ...(phoneChanged ? { phone: validatedPhone.e164, phoneE164: validatedPhone.e164 } : {}),
        gender,
        ...(isVerifiedGmailAccount ? {} : { email: email.trim().toLowerCase() }),
        province,
        documentNumber: documentNumber.trim(),
        ...(currentUser.role === 'admin' ? { accountType } : {}),
        avatar: finalAvatar,
        photoURL: finalAvatar,
        categories: selectedCategories,
        bio,
        experienceYears: Math.max(0, Number(experienceYears) || 0),
        hourlyRateKz: Number(hourlyRateKz)
      },
      res => {
        if (res.success) {
          setProfileError('');
          setSavedSuccess(true);
          setTimeout(() => setSavedSuccess(false), 3000);
        } else {
          setSavedSuccess(false);
          setProfileError(res.message || 'Não foi possível atualizar o perfil devido a um conflito de dados.');
        }
      }
    );
  };

  const toggleProAvailability = () => {
    updateUserProfile({
      status: isProAvailable ? 'ocupado' : 'disponivel'
    });
  };

  return (
    <div className="space-y-6 pb-12">
      
      {/* Hidden file input for opening phone gallery */}
      <input 
        type="file" 
        ref={fileInputRef} 
        accept="image/*" 
        onChange={handleImageUpload} 
        className="hidden" 
      />

      {/* Top Banner Card with Unified Mode Switcher */}
      <div className="bg-slate-900 text-white rounded-3xl p-6 relative overflow-hidden shadow-xl border border-slate-800">
        <div className="absolute right-0 top-0 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"></div>

        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 relative z-10">
          <div 
            className="relative group cursor-pointer shrink-0" 
            onClick={() => !isUploadingPhoto && fileInputRef.current?.click()}
            title="Clique para abrir a galeria e escolher uma foto de perfil"
          >
            <UserAvatar
              src={avatar || currentUser.avatar}
              name={currentUser.name}
              sizeClassName="w-20 h-20"
              roundedClassName="rounded-2xl"
              role={currentUser.role}
              isVerified={currentUser.verified}
              className="border-2 border-emerald-400 shadow-md group-hover:opacity-80 transition-all"
            />
            {isUploadingPhoto && (
              <div className="absolute inset-0 bg-slate-900/70 rounded-2xl flex items-center justify-center">
                <RefreshCw className="w-6 h-6 text-emerald-400 animate-spin" />
              </div>
            )}
            <button 
              type="button"
              disabled={isUploadingPhoto}
              onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}
              className="absolute -bottom-1 -right-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 p-1.5 rounded-full shadow-lg border-2 border-slate-900 transition-transform hover:scale-110 flex items-center justify-center"
              title="Abrir Galeria para escolher Foto de Perfil"
            >
              <Camera className="w-3.5 h-3.5 stroke-[3]" />
            </button>
          </div>

          <div className="text-center sm:text-left flex-1">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <h2 className="text-xl font-extrabold text-white">{currentUser.name}</h2>
              <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[10px] font-black uppercase tracking-wider px-3 py-0.5 rounded-full inline-block">
                {currentUser.role === 'admin'
                  ? '👑 Conta de Administrador (Super Admin)'
                  : currentUser.accountType === 'cliente' 
                    ? '👤 Conta Apenas Cliente' 
                    : currentUser.accountType === 'profissional' 
                      ? '🛠️ Conta Apenas Profissional' 
                      : '🔄 Conta Cliente + Profissional (Dupla)'}
              </span>
            </div>

            <p className="text-xs text-slate-400 flex items-center justify-center sm:justify-start gap-1 mt-1">
              <MapPin className="w-3.5 h-3.5 text-emerald-400" />
              <span>{currentUser.province} • Angola</span>
            </p>

            {/* Quick Mode Switcher & Account Type Selector */}
            {currentUser.role === 'admin' ? (
              <div className="mt-4 p-3 bg-slate-950/80 rounded-2xl border border-amber-500/30 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-left">
                  <p className="text-[11px] font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Crown className="w-3.5 h-3.5 text-amber-400" />
                    Sessão do Administrador Principal
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Acesso exclusivo ao Painel do Administrador para aprovação de pacotes, movimentação financeira e gestão total de contas.
                  </p>
                </div>
                <button
                  onClick={() => setIsHelpModalOpen(true)}
                  className="bg-slate-800 hover:bg-slate-700 text-slate-200 p-2 rounded-xl border border-slate-700 transition-colors shrink-0"
                  title="Ajuda & Suporte"
                >
                  <HelpCircle className="w-4 h-4 text-emerald-400" />
                </button>
              </div>
            ) : (
              <div className="mt-4 p-3 bg-slate-950/80 rounded-2xl border border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-left">
                  <p className="text-[11px] font-extrabold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                    <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-400" />
                    Modo Ativo: <span className="text-emerald-400 uppercase font-black">{userRole}</span>
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    {currentUser.accountType === 'cliente' 
                      ? 'Conta de Cliente registada. Acesso para pesquisar, solicitar orçamentos e contratar serviços em Angola.'
                      : currentUser.accountType === 'duplo' 
                        ? 'Conta Dupla ativa: acesso às duas vertentes (Pedir e Prestar serviços). Alterne o modo a qualquer momento.'
                        : 'Conta de Profissional registada para oferecer e prestar serviços em Angola.'}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {currentUser.accountType === 'duplo' ? (
                    <button
                      onClick={() => switchRole(userRole === 'cliente' ? 'profissional' : 'cliente')}
                      className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black px-4 py-2 rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-md active:scale-95"
                      title="Alternar entre Modo Cliente e Modo Profissional"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      <span>{userRole === 'cliente' ? 'Mudar para Modo Profissional' : 'Mudar para Modo Cliente'}</span>
                    </button>
                  ) : (
                    <span
                      className="bg-slate-800 text-slate-300 font-bold px-3.5 py-2 rounded-xl text-[11px] border border-slate-700"
                      title="Alterações do tipo de conta são efetuadas pela Administração"
                    >
                      Conta {currentUser.accountType === 'profissional' ? 'Profissional' : 'Cliente'}
                    </span>
                  )}

                  <button
                    onClick={() => setIsHelpModalOpen(true)}
                    className="bg-slate-800 hover:bg-slate-700 text-slate-200 p-2 rounded-xl border border-slate-700 transition-colors"
                    title="Ajuda & Suporte"
                  >
                    <HelpCircle className="w-4 h-4 text-emerald-400" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Role-Specific Capabilities Banner */}
      {userRole === 'cliente' ? (
        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="font-extrabold text-xs text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <UserIcon className="w-4 h-4 text-emerald-600" />
              Funcionalidades Ativas no Modo Cliente
            </h3>
            <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 px-2.5 py-0.5 rounded-full border border-emerald-200">
              Cliente Ativo
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200">
              <span className="font-extrabold text-slate-900 block">🔍 Procurar Profissionais</span>
              <span className="text-[10px] text-slate-500">Filtrar por província e categoria.</span>
            </div>
            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200">
              <span className="font-extrabold text-slate-900 block">📋 Pedir Serviços</span>
              <span className="text-[10px] text-slate-500">Enviar solicitação com orçamento Kz.</span>
            </div>
            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200">
              <span className="font-extrabold text-slate-900 block">⭐ Avaliar Trabalhos</span>
              <span className="text-[10px] text-slate-500">Classificação de 1 a 5 estrelas.</span>
            </div>
          </div>

          {currentUser.accountType === 'cliente' && currentUser.role !== 'admin' && (
            <div className="mt-3 p-4 rounded-2xl bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 text-white border border-emerald-500/40 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="bg-amber-400 text-slate-950 text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider inline-block">
                    {!subscriptionsEnabled
                      ? '100% Gratuito • Sem Subscrição Obrigatória'
                      : isWithinChristmasCampaign()
                      ? 'Campanha de Natal • Grátis até 31/01/2027'
                      : `${POST_CAMPAIGN_TRIAL_DAYS} Dias Grátis`}
                  </span>
                  <h4 className="font-black text-sm text-white mt-1">
                    Quer oferecer os seus serviços? Ative o Perfil Profissional (Conta Dupla)
                  </h4>
                  <p className="text-[11px] text-emerald-100/90 mt-0.5 leading-relaxed">
                    {!subscriptionsEnabled
                      ? 'Ative agora o modo profissional na mesma conta e utilize todas as funcionalidades profissionais gratuitamente, mantendo todas as funções de Cliente.'
                      : isWithinChristmasCampaign()
                      ? `Ative agora na mesma conta e usufrua gratuitamente até 31/01/2027 + ${POST_CAMPAIGN_TRIAL_DAYS} dias gratuitos em Fevereiro (01/02 a 14/02/2027), mantendo todas as funções de Cliente.`
                      : `Ative o modo profissional na mesma conta e receba ${POST_CAMPAIGN_TRIAL_DAYS} dias gratuitos corridos (1 vez por utilizador), mantendo todas as funções de Cliente.`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowActivateProForm(prev => !prev);
                    setActivateFeedback(null);
                  }}
                  className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs px-4 py-2.5 rounded-xl transition-all shrink-0"
                >
                  {showActivateProForm ? 'Cancelar' : 'Ativar Perfil Profissional'}
                </button>
              </div>

              {activateFeedback && (
                <div className={`p-3 rounded-xl text-xs font-bold ${
                  activateFeedback.type === 'success'
                    ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-100'
                    : 'bg-rose-500/20 border border-rose-400/40 text-rose-100'
                }`}>
                  {activateFeedback.message}
                </div>
              )}

              {showActivateProForm && (
                <form onSubmit={handleActivateProProfile} className="bg-white text-slate-900 rounded-2xl p-4 space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Categorias em que presta serviços *
                    </label>
                    <CategoryMultiSelect
                      categories={categories}
                      selectedCategories={activateCategories}
                      onChange={setActivateCategories}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Descrição dos seus serviços
                      </label>
                      <input
                        type="text"
                        value={activateBio}
                        onChange={(e) => setActivateBio(e.target.value)}
                        placeholder="Ex: Eletricista residencial e comercial em Luanda..."
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Anos de experiência
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={activateExperienceYears}
                        onChange={(e) => setActivateExperienceYears(Math.max(0, parseInt(e.target.value, 10) || 0))}
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-200 font-bold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={isActivatingPro}
                    className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs py-2.5 rounded-xl transition-all"
                  >
                    {isActivatingPro ? 'A ativar Conta Dupla...' : 'Confirmar Ativação de Perfil Profissional (Conta Dupla)'}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      ) : userRole === 'profissional' ? (
        <div className="bg-slate-900 text-white rounded-3xl p-5 border border-slate-800 shadow-sm space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <h3 className="font-extrabold text-xs text-emerald-400 uppercase tracking-wider flex items-center gap-2">
              <Briefcase className="w-4 h-4" />
              Funcionalidades Ativas no Modo Profissional
            </h3>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-300">
                <strong className={isProAvailable ? 'text-emerald-400' : 'text-amber-400'}>
                  {isProAvailable ? '🟢 Disponível' : '🔴 Indisponível'}
                </strong>
              </span>
              <button
                onClick={toggleProAvailability}
                className={`p-1 rounded-xl transition-all ${isProAvailable ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-400'}`}
                title="Alternar Estado de Disponibilidade"
              >
                {isProAvailable ? <ToggleRight className="w-6 h-6" /> : <ToggleLeft className="w-6 h-6" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-slate-950 rounded-2xl border border-slate-800">
              <span className="font-extrabold text-emerald-300 block">📩 Receber Pedidos</span>
              <span className="text-[10px] text-slate-400">Aceitar ou recusar em direto.</span>
            </div>
            <div className="p-3 bg-slate-950 rounded-2xl border border-slate-800">
              <span className="font-extrabold text-emerald-300 block">📅 Agenda de Trabalhos</span>
              <span className="text-[10px] text-slate-400">Histórico e tarefas ativas.</span>
            </div>
            <div className="p-3 bg-slate-950 rounded-2xl border border-slate-800">
              <span className="font-extrabold text-emerald-300 block">
                {!subscriptionsEnabled
                  ? 'Acesso 100% Gratuito'
                  : isWithinChristmasCampaign()
                  ? 'Campanha Natal Grátis'
                  : `Grátis ${POST_CAMPAIGN_TRIAL_DAYS} Dias`}
              </span>
              <span className="text-[10px] text-slate-400">
                {!subscriptionsEnabled
                  ? 'Sem subscrição obrigatória nem comissões.'
                  : isWithinChristmasCampaign()
                  ? 'Até 31/01/2027 + 14d em Fev.'
                  : 'Sem comissões sobre serviços.'}
              </span>
            </div>
            <div className="p-3 bg-slate-950 rounded-2xl border border-slate-800">
              <span className="font-extrabold text-emerald-300 block">🖼️ Portefólio</span>
              <span className="text-[10px] text-slate-400">Galeria de trabalhos feitos.</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* Verification Status Banner for Professionals */}
      {userRole === 'profissional' && (
        <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-2xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-emerald-600 text-white rounded-xl">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-sm">Estado do Registo Profissional</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Conta profissional verificada e ativa na plataforma J Smart Services Angola.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-100 text-emerald-800">
            Aprovado & Ativo
          </span>
        </div>
      )}

      {/* Common Section: Help Center & Support Contact */}
      <div className="bg-slate-900 text-white rounded-3xl p-5 border border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-emerald-500/10 text-emerald-400 rounded-2xl border border-emerald-500/20 shrink-0">
            <HelpCircle className="w-6 h-6" />
          </div>
          <div>
            <h4 className="font-black text-sm text-white">Centro de Ajuda & Contactar Suporte</h4>
            <p className="text-xs text-slate-400 mt-0.5">
              Dúvidas sobre pagamentos em Kwanzas, regras ou suporte técnico? Fale com a equipa J Smart.
            </p>
          </div>
        </div>

        <button
          onClick={() => setIsHelpModalOpen(true)}
          className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs px-5 py-2.5 rounded-xl transition-all shadow-md shrink-0 flex items-center gap-1.5"
        >
          <PhoneCall className="w-4 h-4" />
          <span>Abrir Suporte 24/7</span>
        </button>
      </div>

      {/* Edit Profile Form */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm">
        <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider mb-4 flex items-center gap-2">
          <UserIcon className="w-4 h-4 text-emerald-600" />
          Editar Dados de Utilizador
        </h3>

        {savedSuccess && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-3 rounded-xl text-xs font-bold mb-4">
            ✓ Perfil atualizado com sucesso!
          </div>
        )}

        {profileError && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3 rounded-xl text-xs font-bold mb-4 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{profileError}</span>
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-4">
          
          {/* Foto de Perfil (Abrir Galeria) */}
          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col space-y-2">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <UserAvatar 
                  src={avatar || currentUser.avatar} 
                  name={currentUser.name} 
                  sizeClassName="w-14 h-14" 
                  roundedClassName="rounded-2xl" 
                  role={currentUser.role} 
                  isVerified={currentUser.verified}
                  className="shrink-0"
                />
                <div>
                  <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Camera className="w-4 h-4 text-emerald-600" />
                    <span>Foto de Perfil</span>
                  </h4>
                  <p className="text-[10px] text-slate-500 mt-0.5">Selecione uma fotografia real da galeria do seu telemóvel ou computador.</p>
                </div>
              </div>
              <button
                type="button"
                disabled={isUploadingPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
              >
                {isUploadingPhoto ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>A processar foto...</span>
                  </>
                ) : (
                  <>
                    <Image className="w-4 h-4" />
                    <span>{avatar || currentUser.avatar ? 'Alterar Foto' : 'Abrir Galeria'}</span>
                  </>
                )}
              </button>
            </div>

            {photoFeedback && (
              <div className={`p-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-all ${
                photoFeedback.type === 'success' 
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' 
                  : 'bg-rose-100 text-rose-800 border border-rose-300'
              }`}>
                {photoFeedback.type === 'success' ? (
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                )}
                <span>{photoFeedback.message}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">Nome Completo</label>
              <input 
                type="text" 
                value={name} 
                onChange={(e) => setName(e.target.value)}
                className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">Género</label>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as 'masculino' | 'feminino')}
                className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white"
              >
                <option value="masculino">👨 Masculino</option>
                <option value="feminino">👩 Feminino</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">Telefone ({ANGOLA_COUNTRY_CODE} Angola — 9 dígitos)</label>
              <div className={`flex items-stretch rounded-xl border bg-white focus-within:ring-2 focus-within:ring-emerald-500 overflow-hidden ${
                phoneError ? 'border-rose-400' : 'border-slate-200'
              }`}>
                <span className="inline-flex items-center px-3 bg-emerald-50 border-r border-slate-200 text-xs font-extrabold text-emerald-800 select-none shrink-0">
                  {ANGOLA_COUNTRY_CODE}
                </span>
                <input 
                  type="tel"
                  inputMode="numeric"
                  maxLength={ANGOLA_PHONE_NATIONAL_LENGTH}
                  value={phoneDigits} 
                  onChange={(e) => {
                    setPhoneDigits(sanitizeAngolaPhoneDigitsInput(e.target.value));
                    if (phoneError) setPhoneError('');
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
                />
                <span className={`inline-flex items-center pr-3 text-[10px] font-extrabold select-none shrink-0 ${
                  phoneDigits.length === ANGOLA_PHONE_NATIONAL_LENGTH ? 'text-emerald-600' : 'text-slate-400'
                }`}>
                  {phoneDigits.length}/{ANGOLA_PHONE_NATIONAL_LENGTH}
                </span>
              </div>
              {phoneError && (
                <p className="text-[11px] text-rose-600 font-bold mt-1 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{phoneError}</span>
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1 flex items-center justify-between">
                <span>Email</span>
                {currentUser.emailVerificationRequired === true && currentUser.role !== 'admin' && (
                  <span className="text-[10px] font-extrabold text-emerald-700">Gmail verificado</span>
                )}
              </label>
              <input 
                type="email" 
                value={email} 
                readOnly={currentUser.emailVerificationRequired === true && currentUser.role !== 'admin'}
                onChange={(e) => {
                  if (currentUser.emailVerificationRequired === true && currentUser.role !== 'admin') return;
                  setEmail(e.target.value);
                }}
                className={`w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none ${
                  currentUser.emailVerificationRequired === true && currentUser.role !== 'admin'
                    ? 'bg-slate-100 text-slate-600 cursor-not-allowed'
                    : ''
                }`}
              />
              {currentUser.emailVerificationRequired === true && currentUser.role !== 'admin' && (
                <p className="text-[10px] text-slate-500 mt-1">
                  O Gmail verificado está protegido para recuperação segura da conta. O login continua por telefone (+244).
                </p>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-500 mb-1">Província Principal em Angola</label>
            <select
              value={province}
              onChange={(e) => setProvince(e.target.value)}
              className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-white"
            >
              {ANGOLA_PROVINCES.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          {currentUser.role !== 'admin' ? (
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1">Tipo de Registo da Conta</label>
              <div className="w-full text-xs p-3.5 rounded-xl border border-slate-200 bg-slate-50 font-extrabold text-slate-800 flex items-center justify-between shadow-sm">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="text-slate-900">
                    {(currentUser.accountType || accountType) === 'cliente'
                      ? '1. Conta Cliente (Pedir e contratar serviços)'
                      : (currentUser.accountType || accountType) === 'profissional'
                        ? '2. Conta Profissional (Oferecer serviços)'
                        : '2. Conta Dupla (Cliente + Profissional 2 em 1)'}
                  </span>
                </div>
                <span className="text-[10px] bg-slate-200/80 text-slate-600 font-bold px-2.5 py-1 rounded-lg shrink-0">
                  Fixado
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1 font-medium">
                <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                <span>O tipo de conta permanece conforme criou no registo. Apenas o administrador pode alterar.</span>
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1 flex items-center gap-1">
                <span>Tipo de Registo da Conta</span>
                <span className="bg-amber-100 text-amber-800 text-[10px] px-1.5 py-0.5 rounded font-black uppercase">Edição de Admin</span>
              </label>
              <select
                value={accountType}
                onChange={(e) => setAccountType(e.target.value as AccountType)}
                className="w-full text-xs p-3 rounded-xl border border-amber-300 font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-amber-50/30"
              >
                <option value="cliente">👤 1. Conta Cliente (Pedir e contratar serviços)</option>
                <option value="profissional">🛠️ 2. Conta Profissional (Oferecer serviços)</option>
                <option value="duplo">🔄 3. Conta Dupla (Cliente + Profissional 2 em 1)</option>
              </select>
            </div>
          )}

          {(userRole === 'profissional' || accountType === 'profissional' || accountType === 'duplo') && (
            <>
              <CategoryMultiSelect
                categories={categories}
                selectedCategories={selectedCategories}
                onChange={setSelectedCategories}
                maxAllowed={7}
              />

              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Anos de Experiência na Área</span>
                  </span>
                  {'experienceVerified' in currentUser && (currentUser as any).experienceVerified ? (
                    <span className="text-[10px] text-emerald-800 font-extrabold bg-emerald-100 px-2 py-0.5 rounded-md border border-emerald-300 flex items-center gap-1">
                      ✅ Experiência verificada
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-600 font-bold bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                      ⚪ Não verificada
                    </span>
                  )}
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
                    className="w-full text-xs p-3 rounded-xl border border-slate-200 font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                  <span className="absolute right-3.5 top-3 text-xs font-bold text-slate-400">anos</span>
                </div>
                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                  Exemplo: 5 anos. Nota: A informação declarada é de sua responsabilidade e inicialmente é classificada como não verificada até confirmação do Administrador.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1">Biografia e Apresentação</label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full text-xs p-3 rounded-xl border border-slate-200 font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                ></textarea>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 p-3.5 rounded-xl text-xs space-y-1">
                <span className="font-extrabold text-emerald-900 block">💰 Preço dos Serviços: A Combinar</span>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Os preços dos seus serviços aparecem no perfil para todos os clientes como <strong>💰 Preço: A combinar</strong>. O valor é negociado diretamente por si com o cliente através do chat antes da realização do trabalho.
                </p>
              </div>
            </>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="submit"
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs transition-all shadow-md shadow-emerald-600/20 flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              <span>Guardar Alterações</span>
            </button>
          </div>

        </form>
      </div>

      {/* Platform Rules & Code of Conduct Button Link */}
      <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-lg shrink-0">
            📜
          </div>
          <div>
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900">
              Regras e Código de Conduta
            </h3>
            <p className="text-[11px] text-slate-500 font-medium mt-0.5">
              Consulte os direitos, deveres, código de conduta, denúncias e medidas disciplinares da plataforma.
            </p>
          </div>
        </div>

        <button
          onClick={() => setIsRulesModalOpen(true)}
          className="w-full sm:w-auto bg-slate-900 hover:bg-slate-800 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs transition-all flex items-center justify-center gap-2 shrink-0 shadow-md"
        >
          <span>📜 Ver Regras e Código de Conduta</span>
        </button>
      </div>

      {/* Cloud & Platform Synchronization Card */}
      <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-center text-lg shrink-0">
            🔄
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900">
                Sincronização com a Nuvem
              </h3>
              <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                syncStatus === 'synced' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
              }`}>
                {syncStatus === 'synced' ? '✓ Atualizado' : syncStatus}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium mt-0.5">
              {lastSyncTimestamp 
                ? `Última sincronização: ${new Date(lastSyncTimestamp).toLocaleTimeString('pt-AO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` 
                : 'Sincronização em tempo real ativa'}
            </p>
          </div>
        </div>

        <button
          onClick={handleProfileSync}
          disabled={isSyncing}
          className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-5 py-2.5 rounded-xl text-xs transition-all flex items-center justify-center gap-2 shrink-0 shadow-md shadow-emerald-600/20"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
          <span>{isSyncing ? 'A Sincronizar Tudo...' : 'Sincronizar Dados Agora'}</span>
        </button>
      </div>

      {profileSyncToast && (
        <div className="bg-emerald-700 text-white text-xs font-bold py-2.5 px-4 rounded-2xl shadow-md flex items-center gap-2 animate-fade-in border border-emerald-500">
          <CheckCircle2 className="w-4 h-4 text-amber-300 shrink-0" />
          <span>{profileSyncToast}</span>
        </div>
      )}

      {/* Account & Session Actions */}
      <div className="bg-slate-100 rounded-3xl p-5 border border-slate-200 space-y-4">
        {/* Reset Demo - Apenas visível para perfil Administrador */}
        {userRole === 'admin' && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h4 className="font-bold text-slate-900 text-xs">Reset de Dados de Demonstração</h4>
              <p className="text-xs text-slate-500 mt-0.5">Restaurar a lista original de pedidos, mensagens e avaliações.</p>
            </div>
            <button
              onClick={resetDemoData}
              className="bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs px-4 py-2 rounded-xl transition-colors flex items-center gap-1.5 shrink-0"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Restaurar Demo</span>
            </button>
          </div>
        )}

        {/* Acções da Conta e Sessão */}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          {(currentUser.role === 'admin' || userRole === 'admin') && (
            <button
              onClick={() => setActiveTab('admin')}
              className="bg-slate-900 hover:bg-slate-800 text-white font-extrabold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 shadow-md transition-all"
              title="Acesso ao Painel Administrativo da J Smart Services"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>👑 Aceder ao Painel Administrativo</span>
            </button>
          )}

          {/* Terminar Sessão (Logout) */}
          <button
            onClick={() => {
              if (window.confirm('Tem a certeza que deseja terminar a sessão?')) {
                logoutUser();
              }
            }}
            className="w-full sm:w-auto ml-auto bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-extrabold px-5 py-2.5 rounded-xl transition-all flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            <span>Terminar Sessão</span>
          </button>
        </div>
      </div>

      {isHelpModalOpen && (
        <HelpSupportModal onClose={() => setIsHelpModalOpen(false)} />
      )}

    </div>
  );
};
