// A steady clock that keeps running when the window is covered or in the background (page timers are throttled then).
self.onmessage = (event: MessageEvent<{ intervalMs: number }>) => {
  setInterval(() => self.postMessage(0), Math.max(16, event.data.intervalMs));
};
export {};
