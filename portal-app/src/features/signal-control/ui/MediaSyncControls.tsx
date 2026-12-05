import { useEffect, useState } from 'react';
import {
  DEFAULT_SYNC, LOOP_LENGTHS, SYNC_LIMITS, SYNC_MODES, SYNC_MODE_HINTS, SYNC_MODE_LABELS, originOf, readout, resolveSync, reverseSupported, targetRate,
  type MediaKind, type MediaSync, type SyncLevel, type SyncMode, type SyncReadout,
} from '../lib/mediaSync';
import type { OverlayItem } from '../lib/graphics';
import { variationFor } from '../lib/overlayAssets';
import { Slider, useShow } from './shared';

export type SyncScope = 'global' | 'preset' | 'variation' | 'instance';
const SCOPE_NAME: Record<SyncScope, string> = { global: 'the workstation', preset: 'this preset', variation: 'this variation', instance: 'this animation' };

/**
 * Tempo-synchronised playback for one level: the workstation, a preset, a variation or one animation. A level that sets nothing
 * inherits the one above it, so the workstation can switch everything on while one animation stays free, or the other way round.
 * This is MEDIA synchronisation (how fast the picture plays); Beat Sync, which times effects, is a separate control.
 */
export function MediaSyncControls({ scope, level, above, onChange, kind, testId, view, instance, durationSec = 0 }: {
  scope: SyncScope; level: SyncLevel | undefined; /** The levels above this one, broadest first, named. */ above?: { name: string; level: SyncLevel | undefined }[];
  onChange: (next: SyncLevel | undefined) => void; kind: MediaKind; testId: string; view?: { readout: SyncReadout } | null; instance?: OverlayItem; durationSec?: number;
}) {
  const { s } = useShow();
  const chain = [...(above ?? []), { name: SCOPE_NAME[scope], level }];
  const sync: MediaSync = resolveSync(chain.map((x) => x.level));
  const inherited = scope !== 'global' && level?.mode === undefined;
  const set = (patch: SyncLevel) => onChange({ ...(level ?? {}), ...patch });
  const engineBpm = s.program.bpm;
  const live = useLiveReadout(instance, sync, engineBpm, s.program.beatAnchorMs, durationSec, kind);
  const shown = instance ? live : view?.readout ?? null;
  const from = (key: keyof MediaSync) => originOf(key, chain);
  const loopsForMode = LOOP_LENGTHS.filter((l) => sync.mode === 'hybrid' || l.group === (sync.mode === 'phrase' ? 'phrase' : sync.mode === 'bar' ? 'bar' : 'beat'));
  const modeLabel = inherited ? `inherits · ${SYNC_MODE_LABELS[sync.mode]}` : SYNC_MODE_LABELS[sync.mode];
  return (
    <details className="sc-ovgroup" data-testid={`${testId}-section`}>
      <summary>Tempo sync · {modeLabel}</summary>
      <div className="sc-ovcontrols" data-testid={testId}>
        <p className="sc-hint">This sets how fast the picture <strong>plays</strong>. It is separate from Beat Sync, which times effects and cues to the beat.</p>
        <label className="sc-field"><span>Playback sync</span>
          <select className="sc-select" aria-label={`${scope} playback sync mode`} data-testid={`${testId}-mode`} value={level?.mode ?? ''} onChange={(e) => (e.target.value ? set({ mode: e.target.value as SyncMode }) : onChange(withoutMode(level)))}>
            {scope !== 'global' && <option value="">Inherit ({SYNC_MODE_LABELS[resolveSync(chain.slice(0, -1).map((x) => x.level)).mode]})</option>}
            {SYNC_MODES.map((m) => <option key={m} value={m}>{SYNC_MODE_LABELS[m]}</option>)}
          </select>
        </label>
        <p className="sc-hint">{SYNC_MODE_HINTS[sync.mode]}{scope !== 'global' && !inherited ? ` (Set here; overrides ${from('mode') === SCOPE_NAME[scope] ? 'the level above' : from('mode')}.)` : ''}</p>
        {sync.mode !== 'free' && (
          <>
            {(sync.mode === 'bpm' || sync.mode === 'hybrid') && (
              <div className="sc-row">
                <label className="sc-field"><span>Reference BPM</span><input className="sc-input" type="number" aria-label={`${scope} reference BPM`} data-testid={`${testId}-ref`} min={0} max={SYNC_LIMITS.refBpm[1]} step={0.5} value={sync.refBpm || ''} placeholder="not set" onChange={(e) => set({ refBpm: Number(e.target.value) || 0 })} /></label>
                <button type="button" className="sc-btn sc-btn--small" data-testid={`${testId}-ref-now`} title="Take the tempo the engine is running at now as this animation's own tempo" onClick={() => set({ refBpm: Math.round(engineBpm * 10) / 10 })}>Use engine BPM ({Math.round(engineBpm)})</button>
              </div>
            )}
            {(sync.mode === 'beat' || sync.mode === 'bar' || sync.mode === 'phrase' || sync.mode === 'hybrid') && (
              <label className="sc-field"><span>One pass lasts</span>
                <select className="sc-select" aria-label={`${scope} loop length`} data-testid={`${testId}-loop`} value={loopsForMode.some((l) => l.id === sync.loop) ? sync.loop : loopsForMode[0].id} onChange={(e) => set({ loop: e.target.value as MediaSync['loop'] })}>
                  {loopsForMode.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </label>
            )}
            <Slider label={`${scope === 'global' ? 'Workstation' : SCOPE_NAME[scope]} playback multiplier`} value={sync.multiplier} min={0.25} max={4} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set({ multiplier: v })} />
            <div className="sc-row">
              <label className="sc-field"><span>Minimum speed</span><input className="sc-input" type="number" aria-label={`${scope} minimum playback speed`} min={SYNC_LIMITS.minRate[0]} max={1} step={0.05} value={sync.minRate} onChange={(e) => set({ minRate: Number(e.target.value) })} /></label>
              <label className="sc-field"><span>Maximum speed</span><input className="sc-input" type="number" aria-label={`${scope} maximum playback speed`} min={1} max={SYNC_LIMITS.maxRate[1]} step={0.25} value={sync.maxRate} onChange={(e) => set({ maxRate: Number(e.target.value) })} /></label>
              <label className="sc-field"><span>Time</span>
                <select className="sc-select" aria-label={`${scope} half or double time`} data-testid={`${testId}-time`} value={sync.timeScale} onChange={(e) => set({ timeScale: Number(e.target.value) as MediaSync['timeScale'] })}>
                  <option value={0.5}>Half time</option><option value={1}>Normal</option><option value={2}>Double time</option>
                </select>
              </label>
            </div>
            <Slider label={`${scope === 'global' ? 'Workstation' : SCOPE_NAME[scope]} tempo smoothing`} value={sync.smoothing} min={0} max={0.95} step={0.05} format={(v) => (v === 0 ? 'at once' : `${Math.round(v * 100)}%`)} onChange={(v) => set({ smoothing: v })} />
            {(sync.mode === 'audio' || sync.mode === 'hybrid') && <Slider label={`${scope} audio depth`} value={sync.audioDepth} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ audioDepth: v })} />}
            <div className="sc-row">
              <label className="sc-field"><span>Reverse</span><input type="checkbox" className="sc-switch" aria-label={`${scope} reverse playback`} disabled={!reverseSupported(kind)} title={reverseSupported(kind) ? undefined : 'A browser cannot play video backwards smoothly'} checked={sync.reverse} onChange={(e) => set({ reverse: e.target.checked })} /></label>
              {(sync.mode === 'beat' || sync.mode === 'bar' || sync.mode === 'phrase') && (
                <>
                  <label className="sc-field"><span>Start on the downbeat</span><input type="checkbox" className="sc-switch" aria-label={`${scope} downbeat alignment`} data-testid={`${testId}-downbeat`} checked={sync.downbeat} onChange={(e) => set({ downbeat: e.target.checked })} /></label>
                  <label className="sc-field"><span>Correct drift</span><input type="checkbox" className="sc-switch" aria-label={`${scope} phase correction`} checked={sync.phaseCorrect} onChange={(e) => set({ phaseCorrect: e.target.checked })} /></label>
                </>
              )}
              <button type="button" className="sc-btn sc-btn--small" data-testid={`${testId}-reset`} onClick={() => onChange(undefined)}>Reset speed</button>
            </div>
          </>
        )}
        <dl className="sc-syncfeed" data-testid={`${testId}-feedback`} aria-label="Tempo-synced speed readout">
          <dt>Original speed</dt><dd data-testid={`${testId}-original`}>{shown?.original ?? '1.00×'}</dd>
          <dt>Effective speed</dt><dd data-testid={`${testId}-effective`}>{shown?.effective ?? (sync.mode === 'free' ? '1.00×' : '…')}</dd>
          <dt>Reference BPM</dt><dd>{shown?.reference ?? (sync.refBpm > 0 ? `${sync.refBpm.toFixed(1)} BPM` : 'none set')}</dd>
          <dt>Engine BPM</dt><dd data-testid={`${testId}-engine`}>{shown?.engineBpm ?? `${engineBpm.toFixed(1)} BPM`}</dd>
          <dt>Musical loop</dt><dd>{shown?.loop ?? 'n/a'}</dd>
          <dt>Status</dt><dd data-testid={`${testId}-status`}>{shown?.status ?? (sync.mode === 'free' ? 'Free running.' : 'Waiting for the next update…')}</dd>
        </dl>
      </div>
    </details>
  );
}

const withoutMode = (level: SyncLevel | undefined): SyncLevel | undefined => { if (!level) return undefined; const { mode: _gone, ...rest } = level; return Object.keys(rest).length ? rest : undefined; };

/** For one animation instance: what the sync is doing to it now, refreshed four times a second from the live frame. */
function useLiveReadout(item: OverlayItem | undefined, sync: MediaSync, engineBpm: number, anchorMs: number, durationSec: number, kind: MediaKind): SyncReadout | null {
  const { c } = useShow();
  const [view, setView] = useState<SyncReadout | null>(null);
  useEffect(() => {
    if (!item) return undefined;
    const refresh = () => {
      const live = c.overlayFrame.current.live[item.id];
      const applied = live ? live.rate : item.speed;
      const ctx = { engineBpm, anchorMs, nowMs: Date.now(), beatsPerBar: 4, hasTempo: true, durationSec, manualRate: item.speed, audioLevel: null, flashSafety: true, kind };
      const next = readout(sync, ctx, targetRate(sync, ctx), applied);
      // Unchanged readings do not re-render: a steady 4 Hz update would keep restarting a page change that is rendering.
      setView((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    refresh();
    const timer = window.setInterval(refresh, 250);
    return () => window.clearInterval(timer);
  }, [c, item, sync, engineBpm, anchorMs, durationSec, kind]);
  return view;
}

/** What one overlay instance's media is, for the controls (one pass in seconds, and its kind). */
export function useInstanceMedia(item: OverlayItem): { kind: MediaKind; durationSec: number } {
  const { s } = useShow();
  if (item.kind === 'generator') return { kind: 'generator', durationSec: 0 };
  const asset = s.overlayLibrary.assets.find((a) => a.id === item.assetId);
  const v = asset ? variationFor(asset, item.variationId) : undefined;
  return { kind: v?.kind === 'video' ? 'video' : 'animation', durationSec: v && (v.kind === 'video' || v.kind === 'animation') ? v.durationSec : 0 };
}

export { DEFAULT_SYNC };
