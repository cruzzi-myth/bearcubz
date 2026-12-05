import { useState } from 'react';
import { useShow } from './shared';

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Local Performance Mode: link the folder of original masters once; Signal Control plays them where they are. */
export function LocalMediaPanel() {
  const { c, s } = useShow();
  const folder = s.library.folder;
  const [manifest, setManifest] = useState<{ name: string; text: string } | null>(null);
  const added = Object.values(s.library.entries).reduce((n, e) => n + e.variations.filter((v) => v.source.kind === 'folder').length, 0);
  return (
    <section className="sc-local" aria-labelledby="sc-local-h" data-testid="local-media">
      <h3 id="sc-local-h" className="sc-view__sub">Local Performance Mode</h3>
      <p className="sc-hint" data-testid="folder-state">
        {folder.kind === 'unsupported' ? 'This browser cannot link folders. Use Google Chrome, or load files one at a time below.'
          : folder.kind === 'none' ? 'No folder linked. Link the folder that holds your masters: they play from the original files, read-only, with no copy and no upload.'
          : folder.kind === 'needs-permission' ? `Folder “${folder.name}” is remembered. Chrome needs you to confirm access again.`
          : folder.kind === 'unreadable' ? `Folder “${folder.name}” cannot be read (moved, renamed or on a drive that is not connected).`
          : `Linked: “${folder.name}” · ${folder.matched} preset video(s) playing from original files${folder.manifestUsed ? ' · using a manifest' : ''}${added ? ` · ${added} added video(s) also use this folder` : ''}.`}
      </p>
      <div className="sc-row">
        {folder.kind === 'needs-permission' && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.reconnectFolder()} data-testid="folder-reconnect">Reconnect local media</button>}
        {folder.kind !== 'unsupported' && <button type="button" className="sc-btn sc-btn--small sc-btn--accent" onClick={() => void c.linkFolder(manifest?.text)} data-testid="folder-link">{folder.kind === 'none' ? 'Link media folder' : 'Link a different folder / rescan'}</button>}
        {folder.kind !== 'unsupported' && folder.kind !== 'none' && <button type="button" className="sc-btn sc-btn--small" onClick={() => void c.unlinkFolder()}>Unlink</button>}
        <label className="sc-btn sc-btn--small sc-file" title="Optional: a manifest kept outside the folder">{manifest ? `Manifest: ${manifest.name}` : 'Choose manifest (optional)'}
          <input type="file" accept=".json,application/json" data-testid="manifest-file" onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size < 500_000) void f.text().then((text) => setManifest({ name: f.name, text })); e.target.value = ''; }} />
        </label>
        <button type="button" className="sc-btn sc-btn--small" onClick={() => download(c.manifestFileName, c.manifestTemplate())}>Manifest template</button>
        <label className="sc-btn sc-btn--small sc-file" title="Select files named 001.jpg, 002.jpg …">Load artwork
          <input type="file" multiple accept="image/jpeg,image/png,image/webp" data-testid="artwork-files" onChange={(e) => { const files = [...(e.target.files ?? [])]; if (files.length) void c.importArtwork(files); e.target.value = ''; }} />
        </label>
      </div>
      <p className="sc-hint">Without a manifest, a file is matched to a preset when its name starts with the preset number (“002 Submerged.mov”) or it is an approved master on record (Liquid Motion, Neo Tokyo). Artwork named by number is picked up too.</p>
    </section>
  );
}
