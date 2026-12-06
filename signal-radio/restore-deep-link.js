// GitHub Pages SPA fallback, part 2 of 2. Part 1 is a /signal-radio/ block in
// the repo-root 404.html (proposed, NOT applied — see
// docs/proposed-production-changes/404.html.patch). Restores the deep path
// before React Router reads the URL. Only same-site paths are accepted.
(function () {
  var params = new URLSearchParams(window.location.search);
  var deepPath = params.get('p');
  if (deepPath && deepPath.charAt(0) === '/' && deepPath.indexOf('//') === -1 && deepPath.indexOf('\\') === -1) {
    params.delete('p');
    var rest = params.toString();
    window.history.replaceState(null, '', '/signal-radio' + deepPath + (rest ? '?' + rest : '') + window.location.hash);
    // The prerendered home snapshot does not match this deep path: hide it until the app renders.
    document.documentElement.setAttribute('data-sr-deep-link', '');
  }
})();

// Prerendered snapshot for a different route (e.g. the SPA fallback served for
// an unknown path): hide it before first paint; the app renders the real page.
(function () {
  var meta = document.querySelector('meta[name="sr-prerendered-route"]');
  if (!meta) return;
  var path = window.location.pathname.replace(/^\/signal-radio/, '').replace(/\/+$/, '') || '/';
  if (path !== meta.getAttribute('content')) document.documentElement.setAttribute('data-sr-deep-link', '');
})();
