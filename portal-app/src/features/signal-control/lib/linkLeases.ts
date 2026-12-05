// Who is still using each temporary file link (blob: address) in THIS window. Pure — unit-tested.
//
// A link has two independent facts: whether the library still hands it out, and who is using it. It is released only
// when both are over: the library has retired it AND nobody holds it. No clock is involved, because a player can need
// a link for as long as its video is on air: every loop pass opens the same link again.
// Links belong to the window that made them. The workstation and the projector each keep their own.

export type LinkHolder = {
  /** Call when a video element (or a one-off reader) starts using the address. */
  hold(url: string): void;
  /** Call once for every hold, after the user has let go of the address. */
  drop(url: string): void;
};

export class LinkLeases implements LinkHolder {
  private holds = new Map<string, number>();
  private retired = new Set<string>();
  private revoke: (url: string) => void;
  private later: (work: () => void) => void;

  /**
   * `later` runs work after the current task. A caller that has just been handed a link, in the same turn as the link
   * was retired, gets to take hold of it first.
   */
  constructor(revoke: (url: string) => void, later: (work: () => void) => void) {
    this.revoke = revoke;
    this.later = later;
  }

  hold(url: string): void {
    if (!url.startsWith('blob:')) return; // signed cloud addresses are not ours to release
    this.holds.set(url, (this.holds.get(url) ?? 0) + 1);
  }

  drop(url: string): void {
    const count = this.holds.get(url);
    if (!count) return;
    if (count > 1) { this.holds.set(url, count - 1); return; }
    this.holds.delete(url);
    if (this.retired.has(url)) this.releaseWhenFree(url);
  }

  /** The library will not hand this link out again. It is released as soon as nobody holds it. */
  retire(url: string): void {
    if (!url.startsWith('blob:')) return;
    this.retired.add(url);
    if (!this.holds.has(url)) this.releaseWhenFree(url);
  }

  private releaseWhenFree(url: string): void {
    this.later(() => {
      if (this.holds.has(url) || !this.retired.delete(url)) return;
      this.revoke(url);
    });
  }

  /** The window or its library is going away: nothing can play from these any more. */
  releaseAll(): void {
    for (const url of this.retired) this.revoke(url);
    this.retired.clear();
    this.holds.clear();
  }

  /** For tests and diagnostics. */
  counts(): { held: number; retiredButHeld: number; awaitingRelease: number } {
    const retiredButHeld = [...this.retired].filter((url) => this.holds.has(url)).length;
    return { held: this.holds.size, retiredButHeld, awaitingRelease: this.retired.size - retiredButHeld };
  }
}
