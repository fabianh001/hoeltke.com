import { useEffect, useState } from 'react';
import { isValidEmail } from '../lib/email';
import { requestSubscription } from '../lib/subscribe-request';

interface Props {
  /** Called once the flow completes, so the terminal can return focus to its input. */
  onDone?: () => void;
}

/** Inline terminal email entry → POST /api/subscribe → confirmation. */
export function TerminalSubscribe({ onDone }: Props) {
  const [value, setValue] = useState('');
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'invalid' | 'failed' | null>(null);

  // When the inline input unmounts on completion, hand focus back to the caller
  // (the terminal's main input). Fires once — `done` never flips back.
  useEffect(() => {
    if (done) onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  if (done) {
    return <span className="text-green">✓ check your inbox to confirm.</span>;
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Ignore an empty submit — e.g. the same Enter that ran `subscribe` reaches
    // the freshly-focused field. Only validate once something's been typed.
    if (pending || !value.trim()) return;
    if (!isValidEmail(value)) {
      setError('invalid');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await requestSubscription({ email: value.trim() });
      setDone(true);
    } catch {
      setError('failed');
    } finally {
      setPending(false);
    }
  };

  return (
    <span>
      <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <span className="text-muted">enter email › </span>
        <input
          autoFocus
          name="email"
          aria-label="Email address"
          inputMode="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={value}
          readOnly={pending}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          className="w-64 min-w-0 max-w-full flex-1 border-0 bg-transparent text-ink placeholder:text-muted caret-[var(--text)]"
        />
      </form>
      {pending && <span className="text-muted">sending…</span>}
      {error && (
        <span className="text-red">
          {error === 'invalid'
            ? "that doesn't look like an email — try again."
            : "couldn't subscribe — please try again later."}
        </span>
      )}
    </span>
  );
}
