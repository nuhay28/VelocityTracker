import { useState } from 'react';
import {
  ArrowRight,
  Bus as BusIcon,
  Compass,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Route as RouteIcon,
  Ticket,
  User as UserIcon,
  UserCheck,
  Zap,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { AuthSession, Role } from '../../types/transit';

interface AuthScreenProps {
  onAuthenticated: (session: AuthSession) => void;
  onContinueAsGuest: () => void;
}

interface DemoAccount {
  label: string;
  icon: typeof UserCheck;
  email: string;
  password: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    label: 'Passenger',
    icon: UserCheck,
    email: 'rider@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
  {
    label: 'Driver 56',
    icon: BusIcon,
    email: 'driver56@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
  {
    label: 'Ticket Collector',
    icon: Ticket,
    email: 'ticketer56@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
];

type RegisterRole = Exclude<Role, 'admin'>;

const REGISTER_ROLES: Array<{
  role: RegisterRole;
  title: string;
  icon: typeof UserCheck;
}> = [
  { role: 'passenger', title: 'Passenger', icon: UserCheck },
  { role: 'driver', title: 'Driver', icon: BusIcon },
  { role: 'ticketer', title: 'Ticket Collector', icon: Ticket },
];

export function AuthScreen({ onAuthenticated, onContinueAsGuest }: AuthScreenProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<RegisterRole>('passenger');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Enter email and password.');
      return;
    }
    if (mode === 'signup') {
      if (name.trim().length < 2) {
        setError('Enter your name (min 2 characters).');
        return;
      }
      if (password.length < 8) {
        setError('Password must be 8+ characters.');
        return;
      }
    }

    setLoading(true);
    try {
      const session =
        mode === 'signin'
          ? await api.login(trimmedEmail, password)
          : await api.register({
              name: name.trim(),
              email: trimmedEmail,
              password,
              role,
            });
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reach Velocity Tracker API.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickFill = (demo: DemoAccount) => {
    setMode('signin');
    setError(null);
    setEmail(demo.email);
    setPassword(demo.password);
  };

  return (
    <div className="relative min-h-full w-full bg-[#F8FAFC] flex flex-col lg:flex-row overflow-y-auto">
      {/* Subtle Light Cartographic Brand Canvas */}
      <div className="relative flex flex-col items-center justify-center bg-white border-b lg:border-b-0 lg:border-r border-slate-200/80 lg:w-[46%] px-6 py-8 lg:p-12 overflow-hidden">
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.14]"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="vt-route-grad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#06B6D4" />
              <stop offset="50%" stopColor="#2563EB" />
              <stop offset="100%" stopColor="#7C3AED" />
            </linearGradient>
          </defs>
          <path
            d="M-60 440 Q 160 280 340 240 T 760 80"
            fill="none"
            stroke="url(#vt-route-grad)"
            strokeWidth="3"
          />
          <path
            d="M -20 520 Q 200 390 410 310 T 760 190"
            fill="none"
            stroke="#06B6D4"
            strokeWidth="1.5"
            strokeDasharray="6 6"
          />
        </svg>

        <div className="relative z-10 flex flex-col items-center text-center max-w-xs space-y-5">
          <img
            src="/brand-logo.png"
            alt="Velocity Tracker"
            className="w-40 sm:w-48 h-auto select-none"
          />

          <p className="text-xs font-medium text-[#64748B] tracking-wide">
            Live Addis Ababa Transit
          </p>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-[#F8FAFC] px-3 py-1 text-[11px] font-semibold text-[#0F172A]">
              <RouteIcon className="h-3 w-3 text-[#06B6D4]" />
              211
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-[#F8FAFC] px-3 py-1 text-[11px] font-semibold text-[#0F172A]">
              <MapPin className="h-3 w-3 text-[#2563EB]" />
              42 Hubs
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-[#F8FAFC] px-3 py-1 text-[11px] font-semibold text-[#0F172A]">
              <Zap className="h-3 w-3 text-[#7C3AED]" />
              2s Sync
            </span>
          </div>
        </div>
      </div>

      {/* Minimal Sign-In / Sign-Up Card */}
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8 lg:p-12">
        <div className="w-full max-w-[390px] rounded-3xl border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.06)] overflow-hidden">
          <div className="p-1.5 m-4 mb-0 rounded-2xl bg-[#F8FAFC] border border-slate-200/70 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`rounded-xl py-2 text-xs font-bold transition-all ${
                mode === 'signin'
                  ? 'bg-white text-[#0F172A] shadow-xs border border-slate-200/70'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`rounded-xl py-2 text-xs font-bold transition-all ${
                mode === 'signup'
                  ? 'bg-white text-[#0F172A] shadow-xs border border-slate-200/70'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={(e) => void submitForm(e)} className="p-5 sm:p-6 space-y-3.5">
            {mode === 'signup' && (
              <>
                <div className="relative">
                  <UserIcon className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#94A3B8]" />
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Full name"
                    className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] pl-10 pr-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none transition-colors"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {REGISTER_ROLES.map((item) => {
                    const Icon = item.icon;
                    const active = role === item.role;
                    return (
                      <button
                        key={item.role}
                        type="button"
                        onClick={() => setRole(item.role)}
                        className={`flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 transition-all ${
                          active
                            ? 'border-[#2563EB] bg-blue-50/70 text-[#2563EB]'
                            : 'border-slate-200 bg-white text-[#64748B] hover:border-slate-300'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                        <span className="text-[11px] font-bold">{item.title}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <div className="relative">
              <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#94A3B8]" />
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email"
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] pl-10 pr-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none transition-colors"
              />
            </div>

            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#94A3B8]" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'Password (8+ chars)' : 'Password'}
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] pl-10 pr-10 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#0F172A]"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 rounded-xl vt-gradient vt-gradient-hover active:scale-[0.99] px-4 py-3 text-sm font-bold text-white shadow-sm transition-all disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>{mode === 'signin' ? 'Continue' : 'Create Account'}</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>

            <div className="pt-2 border-t border-slate-100">
              <div className="grid grid-cols-3 gap-1.5">
                {DEMO_ACCOUNTS.map((demo) => {
                  const Icon = demo.icon;
                  return (
                    <button
                      key={demo.email}
                      type="button"
                      onClick={() => handleQuickFill(demo)}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200/80 bg-[#F8FAFC] hover:border-[#2563EB]/50 hover:bg-blue-50/40 px-2 py-2 text-[11px] font-semibold text-[#0F172A] transition-colors"
                    >
                      <Icon className="h-3 w-3 text-[#2563EB] shrink-0" />
                      <span className="truncate">{demo.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-0.5 text-center">
              <button
                type="button"
                onClick={onContinueAsGuest}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#64748B] hover:text-[#2563EB] transition-colors"
              >
                <Compass className="h-3.5 w-3.5" />
                Explore Live Map
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
