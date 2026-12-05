// A list of overlays with visibility, quick opacity, order, duplicate, remove and every control. The same list edits
// the look on air and an off-air draft; only what the callbacks change differs.
import type { OverlayItem, OverlayKind } from '../lib/graphics';
import { generatorById } from '../lib/generators';
import type { HeldReason } from '../lib/overlayResolve';
import type { OverlayAsset } from '../lib/overlayAssets';
import { HOST_LABEL, OverlayControls } from './OverlayControls';
import { Icon } from './shared';

export const KIND_LABEL: Record<OverlayKind, string> = { image: 'Image', video: 'Video', text: 'Typography', shape: 'Geometric', hud: 'HUD element', atmosphere: 'Atmosphere', generator: 'Generator' };
const HELD_LABEL: Record<HeldReason, string> = { 'generator-limit': 'held back: generator limit', 'video-limit': 'held back: overlay video limit' };

export type StackActions = {
  update: (id: string, patch: Partial<OverlayItem>) => void;
  remove: (id: string) => void;
  move: (id: string, delta: -1 | 1) => void;
  duplicate: (id: string) => void;
};

export type RowNote = { warn: string } | null;

type Props = {
  items: OverlayItem[];
  assets: readonly OverlayAsset[];
  open: string | null;
  onOpen: (id: string | null) => void;
  actions: StackActions;
  held: Record<string, HeldReason>;
  /** What is stopping a row from showing, if anything. */
  note: (item: OverlayItem) => RowNote;
};

export function OverlayStackList({ items, assets, open, onOpen, actions, held, note }: Props) {
  return (
    <ol className="sc-fx__list">
      {items.map((item, index) => {
        const label = (what: string) => `${item.name} ${what}`;
        const problem = note(item);
        const kind = item.kind === 'generator' ? generatorById(item.generator)?.name ?? 'Generator' : KIND_LABEL[item.kind];
        return (
          <li key={item.id} className={`sc-fx__row${item.visible ? ' is-on' : ''}`} data-testid={`overlay-${item.id}`} data-kind={item.kind} data-generator={item.generator}>
            <div className="sc-fx__head">
              <button type="button" className="sc-layer__eye" aria-pressed={item.visible} aria-label={label('visible')} title="Show or bypass this overlay" onClick={() => actions.update(item.id, { visible: !item.visible })}><Icon name={item.visible ? 'eye' : 'eyeOff'} size={15} /></button>
              <button type="button" className="sc-fx__name" aria-expanded={open === item.id} onClick={() => onOpen(open === item.id ? null : item.id)}>
                <span>{item.name}</span>
                <small>{kind} · {HOST_LABEL[item.layer]}{item.role && item.role !== 'overlay' ? ` · ${item.role}` : ''}{item.locked ? ' · locked' : ''}{item.solo ? ' · solo' : ''}{held[item.id] && <span className="sc-hint--warn"> · {HELD_LABEL[held[item.id]]}</span>}{problem && <span className="sc-hint--warn"> · {problem.warn}</span>}</small>
              </button>
              <input type="range" className="sc-fx__quick" min={0} max={1} step={0.01} value={item.opacity} aria-label={label('opacity')} style={{ '--fill': `${item.opacity * 100}%` } as React.CSSProperties} onChange={(e) => actions.update(item.id, { opacity: Number(e.target.value) })} />
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === 0 || item.locked} aria-label={label('move down in the stack')} onClick={() => actions.move(item.id, -1)}><Icon name="up" size={13} /></button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={index === items.length - 1 || item.locked} aria-label={label('move up in the stack')} onClick={() => actions.move(item.id, 1)}><Icon name="down" size={13} /></button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" aria-label={label('duplicate')} title="Duplicate" onClick={() => actions.duplicate(item.id)}><Icon name="copy" size={13} /></button>
              <button type="button" className="sc-btn sc-btn--icon sc-fx__order" disabled={item.locked} title={item.locked ? 'Locked: unlock it to remove it' : undefined} aria-label={label('remove')} onClick={() => actions.remove(item.id)}><Icon name="close" size={13} /></button>
            </div>
            {open === item.id && <OverlayControls item={item} assets={assets} onChange={(patch) => actions.update(item.id, patch)} />}
          </li>
        );
      })}
    </ol>
  );
}
