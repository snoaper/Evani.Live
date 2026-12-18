import type { ButtonHTMLAttributes } from 'react'

/** Only for the human's final confirmation. Opening review is a separate action. */
export function GoLiveButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...props} type="button" className={'ev-go-live ' + className}>
      <svg
        viewBox="0 0 32 32"
        width="32"
        height="32"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="16" cy="16" r="3.3" stroke="none" fill="currentColor" />
        <path d="M10 10a8.5 8.5 0 0 0 0 12M22 10a8.5 8.5 0 0 1 0 12" />
        <path className="ev-signal" d="M6.3 6.3a13.7 13.7 0 0 0 0 19.4M25.7 6.3a13.7 13.7 0 0 1 0 19.4" />
      </svg>
      {props['aria-busy'] ? 'Starting…' : 'Go live'}
    </button>
  )
}
