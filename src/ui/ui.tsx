import type { ButtonHTMLAttributes, ReactNode } from 'react'

// Only classes the host app already uses (its Tailwind build is the only CSS available);
// status colours come from the theme's CSS variables.
export const ERROR = { color: 'var(--status-error)' }
export const WARN = { color: 'var(--status-warning)' }

export function Button({ primary, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      {...rest}
      className={`px-2 py-1 rounded text-xs border border-border ${primary ? 'bg-button-primary' : 'hover:bg-hover'} ${rest.disabled ? 'opacity-60' : 'cursor-pointer'} ${className}`}
    />
  )
}

export const Muted = ({ children }: { children: ReactNode }) => <div className="text-xs text-comment">{children}</div>
export const ErrorLine = ({ error }: { error: string | null }) => (error ? <div className="text-xs" style={ERROR}>{error}</div> : null)

export function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}
