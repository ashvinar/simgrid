/** Counting semaphore: at most `limit` tasks run at once, the rest wait in FIFO order. */
export class ConcurrencyGate {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.waiters = [];
  }

  async run(task) {
    if (this.active >= this.limit) {
      // The releasing task hands its slot straight to us, so `active` is not incremented again.
      await new Promise((resolve) => this.waiters.push(resolve));
    } else {
      this.active += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
