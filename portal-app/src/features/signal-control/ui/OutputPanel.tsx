import { useState, useSyncExternalStore } from 'react';
import { outputStore } from '../engine/outputSettings';
import { FIT_MODES, OUTPUT_LIMITS, PATTERNS, describeDisplay, isDefaultOutput, type DisplayInfo, type FitMode } from '../lib/displayConfig';
import { describeScreens, findTarget } from '../lib/displayRecovery';
import { Slider, useShow } from './shared';

const FIT_LABEL: Record<FitMode, string> = { fit: 'Fit: show the whole picture, bars if the shapes differ', fill: 'Fill: cover the window, crop what overflows', stretch: 'Stretch: fill the window, distort the picture' };
type ScreenDetailsLike = { screens: { label?: string; width: number; height: number; devicePixelRatio?: number; isPrimary?: boolean; isInternal?: boolean }[] };

/** Projector output (Engine → Output): placement and light trim of the program output, test patterns, and what the projector window reports. */
export function OutputPanel() {
  const { c, s } = useShow();
  const { settings, pattern } = useSyncExternalStore(outputStore.subscribe, outputStore.getSnapshot);
  const [displays, setDisplays] = useState<DisplayInfo[] | null>(null);
  const [note, setNote] = useState('');
  const L = OUTPUT_LIMITS;
  const findDisplays = async () => {
    const api = (window as unknown as { getScreenDetails?: () => Promise<ScreenDetailsLike> }).getScreenDetails;
    if (!api) { setNote('This browser cannot list displays. Drag the projector window to the projector and press F.'); setDisplays(null); return; }
    try {
      const details = await api.call(window);
      setDisplays(details.screens.map((d, index) => ({ index, label: d.label ?? '', width: d.width, height: d.height, scale: d.devicePixelRatio ?? 1, primary: Boolean(d.isPrimary), internal: Boolean(d.isInternal) })));
      setNote('');
    } catch { setNote('Display access was not allowed. Allow window management for this site, or drag the projector window to the projector and press F.'); setDisplays(null); }
  };
  const status = s.output.status;
  const state = s.output.state;
  return (
    <div data-testid="output-panel">
      <p className="sc-hint" data-testid="output-promise">These settings trim only what the projector window shows. They never change the show, they are saved on this computer, and the projector window itself carries no controls. Use the projector’s own menus for keystone and anything about the lamp or panel: Signal Control does not copy those.</p>
      {pattern !== 'off' && <p className="sc-hint sc-hint--warn" role="alert" data-testid="output-pattern-warning">A test pattern is showing on the projector now. <button type="button" className="sc-btn sc-btn--small sc-btn--accent" data-testid="output-pattern-off" onClick={() => outputStore.setPattern('off')}>Switch it off</button></p>}

      <h3 className="sc-view__sub">The projector window</h3>
      <dl className="sc-syncfeed" aria-label="Projector window status" data-testid="output-status">
        <div><dt>State</dt><dd data-testid="output-state">{state === 'connected' ? 'connected' : state === 'lost' ? 'not responding (the show carries on here)' : 'not open'}</dd></div>
        <div><dt>Size and mode</dt><dd data-testid="output-size">{state === 'connected' && status ? `${status.width}×${status.height}${status.fullscreen ? ', fullscreen' : ', windowed'}` : '–'}</dd></div>
        <div><dt>Frames</dt><dd data-testid="output-frames">{state === 'connected' && status ? `${status.droppedFrames} dropped of ${status.totalFrames}; longest gap ${Math.round(status.maxGapMs)} ms` : '–'}</dd></div>
        <div><dt>If it goes away</dt><dd>Closing or losing the projector window never stops the workstation. Press Open Projector to bring it back; its trim settings return with it.</dd></div>
      </dl>

      <h3 className="sc-view__sub">Displays</h3>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="output-find-displays" onClick={() => void findDisplays()}>Find displays</button>
        <span className="sc-hint">Chrome asks permission to see your displays. Nothing is moved.</span>
      </div>
      {displays && <ul className="sc-fx__list" data-testid="output-displays">{displays.map((d) => <li key={d.index} className="sc-hint">{describeDisplay(d)}</li>)}</ul>}
      {note && <p className="sc-hint sc-hint--warn" role="status" data-testid="output-note">{note}</p>}
      <p className="sc-hint">To put the picture on the projector: open the projector window, drag it onto that display and double-click it (or press F). A separate full-screen window per display is supported by this method; choosing the display from this panel is not built.</p>

      <h3 className="sc-view__sub">Projector display (choose, and recover)</h3>
      <p className="sc-hint">Optional. Choose the display the projector belongs on and the window is sent there; if that display is unplugged you are warned, the window is not left off screen, and when it is plugged back in the window returns to it (you press F once: the browser will not go fullscreen without a key press). If the window is closed while its display is present it is reopened there. Choose “none” to go back to dragging the window yourself.</p>
      <div className="sc-row">
        <button type="button" className="sc-btn sc-btn--small" data-testid="output-enable-displays" onClick={() => void c.enableDisplays()}>{s.display.enabled ? 'Displays allowed' : 'Allow display control'}</button>
        {s.display.enabled && (
          <label className="sc-field"><span>Projector display</span>
            <select aria-label="Projector display" data-testid="output-display-select" value={s.display.screens.find((x) => findTarget(s.display.target, [x]))?.id ?? ''} onChange={(e) => c.chooseDisplay(e.target.value || null)}>
              <option value="">none (I will drag the window)</option>{s.display.screens.map((d) => <option key={d.id} value={d.id}>{d.label || 'Display'} · {d.width}×{d.height}{d.primary ? ' · primary' : ''}</option>)}
            </select></label>
        )}
      </div>
      {s.display.note && <p className="sc-hint sc-hint--warn" role="status" data-testid="output-display-note">{s.display.note}</p>}
      {s.display.enabled && (
        <dl className="sc-syncfeed" aria-label="Projector display status" data-testid="output-display-status">
          <div><dt>Attached</dt><dd data-testid="output-display-list">{describeScreens(s.display.screens, s.display.windowScreen).join(' | ') || '–'}</dd></div>
          <div><dt>Chosen display</dt><dd data-testid="output-display-chosen">{s.display.target ? `${s.display.target.label || 'unnamed'} · ${s.display.target.width}×${s.display.target.height} · ${s.display.present ? 'present' : 'NOT PRESENT'}` : 'none'}</dd></div>
          {s.display.askFullscreen && <div><dt>Needs you</dt><dd data-testid="output-display-ask">{s.display.askFullscreen}</dd></div>}
        </dl>
      )}

      <h3 className="sc-view__sub">Placement</h3>
      <fieldset className="sc-ovgroup" aria-label="Fit mode">
        <legend>Shape</legend>
        {FIT_MODES.map((m) => <label key={m} className="sc-field"><span>{FIT_LABEL[m]}</span><input type="radio" name="output-fit" aria-label={FIT_LABEL[m]} data-testid={`output-fit-${m}`} checked={settings.fit === m} onChange={() => outputStore.set({ fit: m })} /></label>)}
      </fieldset>
      <Slider label="Shift sideways" min={L.shiftX[0]} max={L.shiftX[1]} step={0.5} value={settings.shiftX} onChange={(v) => outputStore.set({ shiftX: v })} format={(v) => `${v.toFixed(1)}%`} />
      <Slider label="Shift up or down" min={L.shiftY[0]} max={L.shiftY[1]} step={0.5} value={settings.shiftY} onChange={(v) => outputStore.set({ shiftY: v })} format={(v) => `${v.toFixed(1)}%`} />
      <Slider label="Zoom" min={L.zoom[0]} max={L.zoom[1]} step={0.01} value={settings.zoom} onChange={(v) => outputStore.set({ zoom: v })} format={(v) => `${Math.round(v * 100)}%`} />
      <Slider label="Safe area" min={L.safeAreaPct[0]} max={L.safeAreaPct[1]} step={0.5} value={settings.safeAreaPct} onChange={(v) => outputStore.set({ safeAreaPct: v })} format={(v) => (v === 0 ? 'off' : `${v}% on each side`)} />

      <h3 className="sc-view__sub">Light trim</h3>
      <Slider label="Output brightness" min={L.brightness[0]} max={L.brightness[1]} step={0.01} value={settings.brightness} onChange={(v) => outputStore.set({ brightness: v })} format={(v) => `${Math.round(v * 100)}%`} />
      <Slider label="Output contrast" min={L.contrast[0]} max={L.contrast[1]} step={0.01} value={settings.contrast} onChange={(v) => outputStore.set({ contrast: v })} format={(v) => `${Math.round(v * 100)}%`} />
      <Slider label="Output gamma" min={L.gamma[0]} max={L.gamma[1]} step={0.01} value={settings.gamma} onChange={(v) => outputStore.set({ gamma: v })} format={(v) => v.toFixed(2)} />
      <Slider label="Output colour temperature" min={L.temperatureK[0]} max={L.temperatureK[1]} step={100} value={settings.temperatureK} onChange={(v) => outputStore.set({ temperatureK: v })} format={(v) => `${v} K${v === 6500 ? ' (neutral)' : v < 6500 ? ' (warmer)' : ' (cooler)'}`} />
      <p className="sc-hint">Brightness is capped at 130%, and the flash limiter works on the picture before this trim, so trimming up does not make the show flash more often.</p>
      <button type="button" className="sc-btn sc-btn--small" data-testid="output-reset" disabled={isDefaultOutput(settings)} onClick={() => outputStore.reset()}>Reset to defaults</button>

      <h3 className="sc-view__sub">Alignment patterns</h3>
      <div className="sc-row" role="group" aria-label="Test patterns">
        {PATTERNS.map((p) => <button key={p} type="button" className="sc-btn sc-btn--small" aria-pressed={pattern === p} data-testid={`output-pattern-${p}`} onClick={() => outputStore.setPattern(p)}>{p === 'off' ? 'Off' : p[0].toUpperCase() + p.slice(1)}</button>)}
      </div>
      <p className="sc-hint">A pattern is drawn on top of the picture and is switched off every time Signal Control starts. Blackout and the emergency bypass work as usual underneath.</p>
    </div>
  );
}
