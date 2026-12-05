import { useEffect, useState, type FormEvent } from 'react';
import { Dialog, useShow } from './shared';
import { MAX_CATEGORY, MAX_NAME } from '../lib/assetLibrary';

/** A new preset: its name, its number (suggested, and the operator's to change) and an optional category. */
export function AddPresetDialog({ categories, onClose, onCreated }: { categories: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { c } = useShow();
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const [category, setCategory] = useState('');
  const [check, setCheck] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void c.assets.suggestedNumber().then((id) => setNumber((typed) => typed || id)); }, [c]);
  useEffect(() => {
    let current = true;
    if (!number) { setCheck(null); return undefined; }
    void c.assets.checkNumber(number).then((r) => {
      if (!current) return;
      setCheck(!r.ok ? { text: r.error, bad: true } : r.reused ? { text: `SC-${r.id} belonged to a preset deleted earlier. Old cue sets that used it would play this one.`, bad: false } : null);
    });
    return () => { current = false; };
  }, [c, number]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const id = await c.assets.create(name, { id: number, category });
    setBusy(false);
    if (id) onCreated(id);
  }

  return (
    <Dialog title="Add preset" onClose={onClose}>
      <form className="sc-addpreset" onSubmit={(e) => void create(e)}>
        <label>Name<input className="sc-input" aria-label="New preset name" value={name} maxLength={MAX_NAME} autoFocus required onChange={(e) => setName(e.target.value)} /></label>
        <label>Preset number<input className="sc-input" aria-label="New preset number" value={number} maxLength={3} inputMode="numeric" onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} /></label>
        <label>Category (optional)<input className="sc-input" aria-label="New preset category" value={category} maxLength={MAX_CATEGORY} list="sc-categories" onChange={(e) => setCategory(e.target.value)} /></label>
        <datalist id="sc-categories">{categories.map((value) => <option key={value} value={value} />)}</datalist>
        {check && <p className={`sc-hint${check.bad ? ' sc-hint--warn' : ''}`} role="status" data-testid="new-preset-check">{check.text}</p>}
        <p className="sc-hint">The preset appears at once in Performance and in the Set builder. Then add its video below, in its Library row.</p>
        <div className="sc-row">
          <button type="submit" className="sc-btn sc-btn--small sc-btn--accent" data-testid="create-preset" disabled={busy || !name.trim() || check?.bad === true}>Create preset</button>
          <button type="button" className="sc-btn sc-btn--small" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}
