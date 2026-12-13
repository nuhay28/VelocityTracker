import { useState } from 'react';
import {
  ArrowRight,
  Bus as BusIcon,
  Compass,
  Eye,
  EyeOff,
  Loader2,
  Shield,
  Ticket,
  UserCheck,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { AuthSession, Role } from '../../types/transit';
import { BrandMark } from '../common/BrandMark';

interface AuthScreenProps {
  onAuthenticated: (session: AuthSession) => void;
  onContinueAsGuest: () => void;
}

interface DemoAccount {
  label: string;
  sublabel: string;
  email: string;
  password: string;
}

const DEMO_CREW_AND_RIDER: DemoAccount[] = [
  {
    label: 'Rider',
    sublabel: 'Passenger map',
    email: 'rider@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
  {
    label: 'Driver (Bus 56)',
    sublabel: 'Live GPS & BLE',
    email: 'driver56@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
  {
    label: 'Ticketer (Bus 56)',
    sublabel: 'Weyala failover',
    email: 'ticketer56@velocitytrack.et',
    password: 'VelocityDemo123!',
  },
];

type RegisterRole = Exclude<Role, 'admin'>;

const REGISTER_ROLES: Array<{
  role: RegisterRole;
  title: string;
  desc: string;
  icon: typeof UserCheck;
}> = [
  {
    role: 'passenger',
    title: 'Rider',
    desc: 'Track buses & trips',
    icon: UserCheck,
  },
  {
    role: 'driver',
    title: 'Driver',
    desc: 'Stream vehicle GPS',
    icon: BusIcon,
  },
  {
    role: 'ticketer',
    title: 'Ticketer',
    desc: 'Standby failover',
    icon: Ticket,
  },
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
      setError('Please enter your email and password.');
      return;
    }
    if (mode === 'signup') {
      if (name.trim().length < 2) {
        setError('Please enter your full name (at least 2 characters).');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'signin') {
        const session = await api.login(trimmedEmail, password);
        onAuthenticated(session);
      } else {
        const session = await api.register({
          name: name.trim(),
          email: trimmedEmail,
          password,
          role,
        });
        onAuthenticated(session);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to connect to VelocityTrack server. Verify backend is running.',
      );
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
    <div className="min-h-full w-full bg-[#F4F5F7] flex flex-col lg:flex-row">
      {/* Left Cartographic Mobility Context Panel (Desktop) / Compact Brand Header (Mobile) */}
      <div className="relative overflow-hidden bg-[#111318] text-white lg:w-[46%] xl:w-[48%] px-6 py-8 sm:px-10 lg:px-14 lg:py-12 flex flex-col justify-between">
        {/* Crisp street-grid geometric motif */}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.09]"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <defs>
            <pattern id="addis-grid" width="48" height="48" patternUnits="userSpaceOnUse">
              <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#FFFFFF" strokeWidth="0.75" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#addis-grid)" />
          <path
            d="M-40 320 Q 180 260 360 190 T 760 110"
            fill="none"
            stroke="#F5B800"
            strokeWidth="3"
          />
          <path
            d="M 120 -20 L 210 220 L 290 540"
            fill="none"
            stroke="#1779C2"
            strokeWidth="2.5"
          />
          <path
            d="M 40 460 Q 240 380 420 420 T 740 340"
            fill="none"
            stroke="#E11D48"
            strokeWidth="2"
          />
        </svg>

        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandMark size={38} />
            <div>
              <div className="font-display text-lg font-extrabold tracking-tight text-white">
                VelocityTrack
              </div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#F5B800]">
                Addis Ababa Transit
              </div>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[11px] font-medium text-white/85">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0F9D58]" />
            211 Routes Live
          </span>
        </div>

        <div className="relative z-10 my-8 lg:my-0 max-w-md space-y-4">
          <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-[1.12] tracking-tight">
            Every Anbessa, Sheger &amp; Green Addis corridor, live on one map.
          </h1>
          <p className="text-sm sm:text-[15px] leading-relaxed text-[#A3ABB8]">
            Plan multi-leg trips across 1,194 Addis stops, watch buses approach in real time, and
            keep fleet telemetry alive with automatic Driver-to-Ticketer failover.
          </p>

          <div className="hidden sm:grid grid-cols-3 gap-2.5 pt-2">
            <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
              <div className="font-mono-tabular text-lg font-bold text-[#F5B800]">211</div>
              <div className="text-[11px] text-[#A3ABB8]">Bus Corridors</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
              <div className="font-mono-tabular text-lg font-bold text-white">41</div>
              <div className="text-[11px] text-[#A3ABB8]">Major Terminals</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
              <div className="font-mono-tabular text-lg font-bold text-[#0F9D58]">2.0s</div>
              <div className="text-[11px] text-[#A3ABB8]">Failover Sync</div>
            </div>
          </div>
        </div>

        <div className="relative z-10 hidden lg:flex items-center gap-2 text-xs text-[#8892A2]">
          <Shield className="h-3.5 w-3.5 text-[#F5B800]" />
          <span>Signed-in sessions use JWT Bearer authentication · Addis Ababa bounds locked</span>
        </div>
      </div>

      {/* Right Sign-In / Sign-Up Card */}
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8 lg:p-12">
        <div className="w-full max-w-[420px] rounded-2xl border border-[#E5E7EB] bg-white shadow-sm overflow-hidden">
          {/* Segmented Mode Switch */}
          <div className="p-2 bg-[#F6F7F9] border-b border-[#E5E7EB] grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`rounded-xl py-2 text-xs font-bold transition-all ${
                mode === 'signin'
                  ? 'bg-white text-[#111318] shadow-xs border border-[#E5E7EB]'
                  : 'text-[#5C6472] hover:text-[#111318]'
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
                  ? 'bg-white text-[#111318] shadow-xs border border-[#E5E7EB]'
                  : 'text-[#5C6472] hover:text-[#111318]'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={(e) => void submitForm(e)} className="p-6 space-y-4">
            <div>
              <h2 className="font-display text-xl font-bold text-[#111318]">
                {mode === 'signin' ? 'Welcome back' : 'Join VelocityTrack'}
              </h2>
              <p className="text-xs text-[#5C6472] mt-0.5">
                {mode === 'signin'
                  ? 'Sign in with your email to open your Addis transit workspace.'
                  : 'Create an account to ride, drive, or operate standby ticketer failover.'}
              </p>
            </div>

            {mode === 'signup' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#111318] mb-1.5">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Abebe Kebede"
                    className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5 text-sm text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#111318] mb-1.5">
                    Account Role
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {REGISTER_ROLES.map((item) => {
                      const Icon = item.icon;
                      const active = role === item.role;
                      return (
                        <button
                          key={item.role}
                          type="button"
                          onClick={() => setRole(item.role)}
                          className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition-all ${
                            active
                              ? 'border-[#111318] bg-[#111318] text-white'
                              : 'border-[#E5E7EB] bg-white text-[#111318] hover:border-[#C5CAD3]'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 mb-1.5 ${
                              active ? 'text-[#F5B800]' : 'text-[#5C6472]'
                            }`}
                          />
                          <span className="text-xs font-bold leading-tight">{item.title}</span>
                          <span
                            className={`text-[10px] leading-tight mt-0.5 ${
                              active ? 'text-white/75' : 'text-[#5C6472]'
                            }`}
                          >
                            {item.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#111318] mb-1.5">
                Email Address
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@velocitytrack.et"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5 text-sm text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#111318] mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'Minimum 8 characters' : 'Enter password'}
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5 pr-10 text-sm text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5C6472] hover:text-[#111318]"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#F5B800] hover:bg-[#E5AC00] active:scale-[0.99] px-4 py-3 text-sm font-bold text-[#111318] transition-all disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {mode === 'signin' ? 'Signing in...' : 'Creating account...'}
                </>
              ) : (
                <>
                  {mode === 'signin' ? 'Continue' : 'Create Account & Start'}
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>

            {/* Quick-fill demo credentials (Rider, Driver, Ticketer only — never Admin) */}
            <div className="pt-2 border-t border-[#E5E7EB]">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6472]">
                  Demo Accounts (Quick Fill)
                </span>
                <span className="text-[10px] text-[#8E96A4]">Admins sign in above</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {DEMO_CREW_AND_RIDER.map((demo) => (
                  <button
                    key={demo.email}
                    type="button"
                    onClick={() => handleQuickFill(demo)}
                    className="rounded-lg border border-[#E5E7EB] bg-[#F6F7F9] hover:border-[#111318] hover:bg-white px-2 py-1.5 text-left transition-colors"
                  >
                    <div className="text-[11px] font-bold text-[#111318] truncate">
                      {demo.label}
                    </div>
                    <div className="text-[10px] text-[#5C6472] truncate">{demo.sublabel}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={onContinueAsGuest}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5C6472] hover:text-[#111318] transition-colors"
              >
                <Compass className="h-3.5 w-3.5" />
                Explore Addis Map as Guest
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
