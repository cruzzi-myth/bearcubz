import { useState } from 'react';
import { CUSTOM_LIMITS, PROFILE_IDS, PROFILES, profileFor, type CustomProfile, type ProfileId } from '../lib/mediaLimits';
import type { ImportProfileChoice } from '../engine/showController';
import { useShow } from './shared';

const LABEL: Record<ProfileId, string> = { original: PROFILES.original.label, high: PROFILES.high.label, balanced: PROFILES.balanced.label, performance: PROFILES.performance.label, custom: 'Custom' };

/**
 * How animated pictures are converted to video on this computer: Original, High Quality, Balanced, Performance or Custom.
 * It applies to every place media comes in (cinematic presets and variations, overlays, atmospheres, backgrounds, foregrounds,
 * branding, transitions, cue assets), because there is one converter. The original file is never changed.
 */
export function ImportQuality({ onChange }: { onChange?: () => void }) {
  const { c } = useShow();
  const [state, setState] = useState(() => c.importProfile);
  const apply = (id: ImportProfileChoice, custom: Partial<CustomProfile> = state.custom) => { c.setImportProfile(id, custom); setState(c.importProfile); onChange?.(); };
  const standard = state.id === 'standard';
  const profile = profileFor(state.id === 'standard' ? 'balanced' : state.id, state.custom);
  return (
    <div className="sc-ual__quality" data-testid="import-quality">
      <label className="sc-field"><span>Quality</span>
        <select className="sc-select" aria-label="Import quality profile" data-testid="import-profile" value={state.id} onChange={(e) => apply(e.target.value as ImportProfileChoice)}>
          <option value="standard">Standard (as before)</option>
          {PROFILE_IDS.map((id) => <option key={id} value={id}>{LABEL[id]}</option>)}
        </select>
      </label>
      <span className="sc-hint" data-testid="import-profile-hint">{standard ? 'Every frame, up to 2048 pixels a side: what earlier builds did. Videos already made are kept; nothing is converted again.' : profile.hint}{!standard && !profile.keepOriginal ? ` Up to ${profile.maxSide} px, ${profile.maxFps ? `${profile.maxFps} fps` : 'every frame'}${profile.keepAlpha ? ', transparency kept' : ', transparency dropped'}.` : ''}</span>
      {state.id === 'custom' && (
        <div className="sc-row" data-testid="import-custom">
          <label className="sc-field"><span>Longest side (px)</span><input className="sc-input" type="number" aria-label="Custom longest side" min={CUSTOM_LIMITS.maxSide[0]} max={CUSTOM_LIMITS.maxSide[1]} step={10} value={profile.maxSide} onChange={(e) => apply('custom', { ...state.custom, maxSide: Number(e.target.value) })} /></label>
          <label className="sc-field"><span>Frames per second</span><input className="sc-input" type="number" aria-label="Custom frame rate" min={CUSTOM_LIMITS.maxFps[0]} max={CUSTOM_LIMITS.maxFps[1]} value={profile.maxFps} onChange={(e) => apply('custom', { ...state.custom, maxFps: Number(e.target.value) })} /></label>
          <label className="sc-field"><span>Compression (0 best, 63 smallest)</span><input className="sc-input" type="number" aria-label="Custom compression" min={CUSTOM_LIMITS.quantizer[0]} max={CUSTOM_LIMITS.quantizer[1]} value={profile.quantizer} onChange={(e) => apply('custom', { ...state.custom, quantizer: Number(e.target.value) })} /></label>
          <label className="sc-field"><span>Keep transparency</span><input type="checkbox" className="sc-switch" aria-label="Custom keep transparency" checked={profile.keepAlpha} onChange={(e) => apply('custom', { ...state.custom, keepAlpha: e.target.checked })} /></label>
        </div>
      )}
    </div>
  );
}
