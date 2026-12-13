import { useRef, useState } from 'react';
import { Camera, CheckCircle2, LogOut, ShieldCheck, User as UserIcon, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { PublicUser } from '../../types/transit';
import { RoleBadge } from './BrandMark';

interface ProfileModalProps {
  user: PublicUser;
  onClose: () => void;
  onUserUpdated: (user: PublicUser) => void;
  onSignOut: () => void;
}

export function ProfileModal({
  user,
  onClose,
  onUserUpdated,
  onSignOut,
}: ProfileModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const displayAvatar = previewUrl ?? user.avatarUrl;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setError('Photo must be smaller than 4 MB.');
      return;
    }
    setError(null);
    setSavedNotice(false);
    setSelectedFile(file);
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
  };

  const handleUpload = async () => {
    if (!selectedFile) return;
    setUploading(true);
    setError(null);
    try {
      const updated = await api.uploadAvatar(selectedFile);
      onUserUpdated(updated);
      setSelectedFile(null);
      setPreviewUrl(null);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload avatar');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1300] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4">
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white border border-[#E5E7EB] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E7EB]">
          <div>
            <h2 className="font-display text-base font-bold text-[#111318]">Account & Profile</h2>
            <p className="text-xs text-[#5C6472]">Manage your VelocityTrack identity</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F6F7F9] text-[#111318] hover:bg-[#E5E7EB] transition-colors"
            aria-label="Close profile"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <div className="flex items-center gap-4">
            <div className="relative">
              <div className="h-18 w-18 rounded-2xl border border-[#E5E7EB] bg-[#F6F7F9] overflow-hidden flex items-center justify-center">
                {displayAvatar ? (
                  <img
                    src={displayAvatar}
                    alt={user.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <UserIcon className="h-8 w-8 text-[#5C6472]" />
                )}
              </div>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="absolute -bottom-1.5 -right-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[#111318] text-white border-2 border-white shadow-sm hover:bg-[#2B313B]"
                title="Change photo"
              >
                <Camera className="h-3.5 w-3.5" />
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="font-display text-lg font-bold text-[#111318] truncate">
                {user.name}
              </div>
              <div className="text-xs text-[#5C6472] truncate mb-1.5">{user.email}</div>
              <RoleBadge role={user.role} />
            </div>
          </div>

          {selectedFile && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#111318] truncate">
                  {selectedFile.name}
                </p>
                <p className="text-[11px] text-[#5C6472]">
                  Ready to save ({Math.round(selectedFile.size / 1024)} KB)
                </p>
              </div>
              <button
                type="button"
                disabled={uploading}
                onClick={() => void handleUpload()}
                className="shrink-0 rounded-lg bg-[#111318] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2B313B] disabled:opacity-50"
              >
                {uploading ? 'Uploading...' : 'Save Photo'}
              </button>
            </div>
          )}

          {savedNotice && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              Profile photo updated successfully.
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#5C6472]">User ID</span>
              <span className="font-mono-tabular text-[#111318]">{user.id.slice(0, 12)}…</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5C6472]">Session Auth</span>
              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                <ShieldCheck className="h-3.5 w-3.5" /> JWT Active
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex-1 rounded-xl border border-[#E5E7EB] bg-white px-4 py-2.5 text-xs font-semibold text-[#111318] hover:bg-[#F6F7F9] transition-colors"
            >
              Choose Photo
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-50 border border-rose-200 px-4 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
