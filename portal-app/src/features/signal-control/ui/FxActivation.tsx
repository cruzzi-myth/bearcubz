// The live button of an effect that is armed rather than simply on: held down, or pressed for a set time.
import { keyOf, type EffectState } from '../fx/rack';
import { useShow } from './shared';

export function FxLiveButton({ effect, name }: { effect: EffectState; name: string }) {
  const { c } = useShow();
  const mode = effect.trigger?.mode;
  if (!effect.enabled || !mode || mode === 'toggle') return null;
  const key = keyOf(effect);
  if (mode === 'beat') return <span className="sc-fx__flag" title="Comes on with the beat">on beat</span>;
  if (mode === 'timed') return <button type="button" className="sc-btn sc-btn--small sc-fx__live" aria-label={`Fire ${name}`} onClick={() => c.fireEffect(key)}>Fire</button>;
  const hold = (down: boolean) => c.holdEffect(key, down);
  return (
    <button
      type="button" className="sc-btn sc-btn--small sc-fx__live" aria-label={`Hold ${name}`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); hold(true); }}
      onPointerUp={() => hold(false)} onPointerCancel={() => hold(false)} onLostPointerCapture={() => hold(false)}
      onKeyDown={(e) => { if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); hold(true); } }}
      onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); hold(false); } }}
      onBlur={() => hold(false)}
    >Hold</button>
  );
}
