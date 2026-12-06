export class RequestBudget {
  private remaining: number;
  private nextAllowedAt = 0;

  constructor(
    maxRequests: number,
    private readonly intervalMs: number,
  ) {
    if (!Number.isInteger(maxRequests) || maxRequests < 1) {
      throw new Error("Request budget must be a positive integer");
    }
    if (!Number.isFinite(intervalMs) || intervalMs < 0) {
      throw new Error("Request interval must be zero or a positive number");
    }
    this.remaining = maxRequests;
  }

  async acquire(context: string): Promise<void> {
    if (this.remaining <= 0) {
      throw new Error(`Request budget exhausted during ${context}`);
    }
    this.remaining -= 1;
    const now = Date.now();
    const wait = Math.max(0, this.nextAllowedAt - now);
    this.nextAllowedAt = now + wait + this.intervalMs;
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
