// Signal Control asks "are you sure?" with its own dialog (a browser confirm() would pause the projector). Tests answer
// it the way they used to accept confirm(): by pressing its action button, and recording what it asked.
// A test that needs the question to stay open sets sessionStorage 'sc-hold-confirm'.
export const answerConfirms = (context) => context.addInitScript(() => {
  const answer = () => {
    const yes = document.querySelector('[data-testid="confirm-yes"]');
    if (!yes || yes.dataset.seen || sessionStorage.getItem('sc-hold-confirm')) return;
    yes.dataset.seen = 'yes';
    sessionStorage.setItem('sc-confirms', JSON.stringify([...JSON.parse(sessionStorage.getItem('sc-confirms') ?? '[]'), document.querySelector('[data-testid="confirm-message"]')?.textContent ?? '']));
    // At once, in the same turn as the click that asked: a test's next step must not overtake the answer.
    yes.click();
  };
  new MutationObserver(answer).observe(document, { childList: true, subtree: true });
});
export const confirmsAsked = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('sc-confirms') ?? '[]'));
