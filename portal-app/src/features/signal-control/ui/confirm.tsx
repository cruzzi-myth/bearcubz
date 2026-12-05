// "Are you sure?" without stopping the show. The browser's own confirm() pauses the page's code until it is answered,
// and the projector window shares that code's thread: the projector stops drawing, loops stop being scheduled, and
// blackout and bypass stop answering. This is an ordinary dialog instead, so everything keeps running behind it.
// Never use window.confirm, alert or prompt in Signal Control (tests/security/signalControlStandby.test.mjs checks).
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Dialog } from './shared';

type Pending = { message: string; action: string; answer: (ok: boolean) => void };

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const publish = (next: Pending | null) => { pending = next; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Resolves true only if the operator presses the action button. A newer question cancels an unanswered one. */
export function confirmAction(message: string, action = 'Yes, do it'): Promise<boolean> {
  pending?.answer(false);
  return new Promise((resolve) => {
    const question: Pending = { message, action, answer: (ok) => { if (pending !== question) return; publish(null); resolve(ok); } };
    publish(question);
  });
}

function Question({ question }: { question: Pending }) {
  const cancel = useRef<HTMLButtonElement>(null);
  // Cancel holds the focus, so a stray Enter or Space cannot delete anything.
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <Dialog title="Please confirm" onClose={() => question.answer(false)}>
      <p data-testid="confirm-message">{question.message}</p>
      <div className="sc-row">
        <button type="button" ref={cancel} className="sc-btn sc-btn--small" data-testid="confirm-no" onClick={() => question.answer(false)}>Cancel</button>
        <button type="button" className="sc-btn sc-btn--small sc-btn--warn" data-testid="confirm-yes" onClick={() => question.answer(true)}>{question.action}</button>
      </div>
      <p className="sc-hint">The show keeps running. B blacks out and X bypasses the effects while this is open.</p>
    </Dialog>
  );
}

export function ConfirmHost() {
  const question = useSyncExternalStore(subscribe, () => pending);
  // A question left open when the workstation closes is answered "no".
  useEffect(() => () => { pending?.answer(false); }, []);
  return question ? <Question key={question.message} question={question} /> : null;
}
