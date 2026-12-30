import { useId, useState } from 'react';

export function PasswordField({ label = 'Password', name = 'password', creating = false }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const toggle = (visible ? 'Hide ' : 'Show ') + label.toLowerCase();
  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    <div className="password-box">
      <input id={id} name={name} type={visible ? 'text' : 'password'}
        autoComplete={creating ? 'new-password' : 'current-password'}
        minLength={creating ? 6 : undefined} maxLength={128} required
        placeholder={creating ? 'At least 6 characters' : undefined}
        autoCapitalize="none" spellCheck={false} />
      <button type="button" aria-label={toggle} title={toggle} aria-controls={id}
        onClick={() => setVisible(value => !value)}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="M3 3L21 21" />}
        </svg>
      </button>
    </div>
  </div>;
}
