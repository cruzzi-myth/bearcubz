// Signal Control names its browser storage after the signed-in account. Tests that look inside storage use
// window.scName(name) to get the same name the app uses.
export const scopedStorage = (context) => context.addInitScript(() => {
  window.scName = (name) => {
    const key = Object.keys(window.localStorage).find((k) => /^sb-.+-auth-token$/.test(k));
    const id = key ? JSON.parse(window.localStorage.getItem(key))?.user?.id : null;
    if (!id) throw new Error('scName: no signed-in account in this page');
    return `${name}~${id}`;
  };
});
