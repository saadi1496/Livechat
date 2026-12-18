import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { avatarHue, cx, initials } from '../lib/util';

export function Logo({ size = 32, wordmark = false, className }: { size?: number; wordmark?: boolean; className?: string }) {
  return (
    <span className={cx('logo', className)}>
      <img src="/logo.svg" width={size} height={size} alt="VYRO" draggable={false} />
      {wordmark && <span className="logo-word">VYRO</span>}
    </span>
  );
}

export function Avatar({
  user, size = 40, online, className, onClick, title,
}: {
  user: { id?: string; displayName?: string; username?: string; avatar?: string | null; deleted?: boolean } | null | undefined;
  size?: number;
  online?: boolean;
  className?: string;
  onClick?: () => void;
  title?: string;
}) {
  const name = user?.deleted ? '?' : (user?.displayName || user?.username || '?');
  const hue = avatarHue(user?.id || name);
  const style: React.CSSProperties = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) };
  if (!user?.avatar) {
    style.background = `linear-gradient(140deg, hsl(${hue} 72% 56%), hsl(${(hue + 48) % 360} 72% 46%))`;
  }
  return (
    <span className={cx('avatar', className)} style={style} onClick={onClick} title={title || name} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}>
      {user?.avatar ? <img src={user.avatar} alt="" draggable={false} /> : <span aria-hidden>{user?.deleted ? '?' : initials(name)}</span>}
      {online && <i className="presence-dot" aria-label="online" />}
    </span>
  );
}

export function Spinner({ size = 20, className }: { size?: number; className?: string }) {
  return <span className={cx('spinner', className)} style={{ width: size, height: size }} role="status" aria-label="Loading" />;
}

export function Modal({
  open, onClose, title, children, footer, wide, sheet,
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  sheet?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={cx('modal', wide && 'modal-wide', sheet && 'modal-sheet')} role="dialog" aria-modal="true">
        {title && (
          <div className="modal-head">
            <h3>{title}</h3>
            <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      className={cx('toggle', checked && 'on')}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function EmptyState({ icon, title, text, action }: { icon?: React.ReactNode; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h4>{title}</h4>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function SwitchRow({ title, text, checked, onChange, disabled }: { title: string; text?: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="row-item">
      <div className="row-text">
        <div className="row-title">{title}</div>
        {text && <div className="row-sub">{text}</div>}
      </div>
      <Toggle checked={checked} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );
}

export function ToastStack({ toasts, onDismiss }: { toasts: { id: string; text: string; kind: string }[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', 'toast-' + t.kind)} onClick={() => onDismiss(t.id)} role="status">
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Full-screen image lightbox */
export function Lightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);
  if (!src) return null;
  return (
    <div className="lightbox" onClick={onClose} role="dialog" aria-modal="true">
      <img src={src} alt="" />
      <button className="icon-btn lightbox-close" onClick={onClose} aria-label="Close"><X size={20} /></button>
    </div>
  );
}
