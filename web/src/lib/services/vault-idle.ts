import type { VaultStatus } from './vault.service';

export const VAULT_IDLE_MS = 30_000;
const RENEW_THROTTLE_MS = 1000;

// Server expiry is a second upper bound. Responses never move the local last-input deadline.
export class VaultIdleController {
  private deadline = 0;
  private serverDeadline = 0;
  private lastRenewal = Number.NEGATIVE_INFINITY;
  private epoch = 0;
  private active = false;
  private inFlight = false;
  private pending = false;
  private timer?: ReturnType<typeof setTimeout>;
  private renewalTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private renew: () => Promise<VaultStatus>,
    private expire: () => void,
    private renewed: (status: VaultStatus) => void = () => {},
  ) {}

  status(status: VaultStatus | null) {
    if (!status?.unlocked || !status.expiresAt) {
      this.stop();
      return;
    }
    if (!this.active) {
      this.active = true;
      this.deadline = Date.now() + VAULT_IDLE_MS;
    }
    this.serverDeadline = Date.parse(status.expiresAt);
    this.check();
  }

  activity(event: Pick<Event, 'isTrusted'>) {
    if (!event.isTrusted || !this.active || !this.check()) {
      return;
    }
    this.deadline = Date.now() + VAULT_IDLE_MS;
    this.pending = true;
    this.schedule();
    this.queueRenewal();
  }

  check() {
    if (!this.active) {
      return false;
    }
    if (!Number.isFinite(this.serverDeadline) || Date.now() >= Math.min(this.deadline, this.serverDeadline)) {
      this.stop();
      this.expire();
      return false;
    }
    this.schedule();
    return true;
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), Math.max(0, Math.min(this.deadline, this.serverDeadline) - Date.now()));
  }

  private queueRenewal() {
    if (this.inFlight || !this.pending || !this.active) {
      return;
    }
    clearTimeout(this.renewalTimer);
    this.renewalTimer = setTimeout(
      () => void this.flush(),
      Math.max(0, this.lastRenewal + RENEW_THROTTLE_MS - Date.now()),
    );
  }

  private async flush() {
    if (!this.check() || !this.pending) {
      return;
    }
    this.pending = false;
    this.inFlight = true;
    this.lastRenewal = Date.now();
    const epoch = this.epoch;
    try {
      const status = await this.renew();
      if (epoch !== this.epoch || !this.active || !this.check()) {
        return;
      }
      if (!status.unlocked || !status.expiresAt) {
        this.stop();
        this.expire();
        return;
      }
      this.serverDeadline = Date.parse(status.expiresAt);
      if (this.check()) {
        this.renewed(status);
      }
    } catch (error_) {
      if (epoch === this.epoch && this.active) {
        if (error_ instanceof DOMException && error_.name === 'AbortError') {
          // A cache purge can abort renewal for this same real input. Retry its intent,
          // retaining both original deadlines; this is never fresh background activity.
          this.pending = true;
        } else {
          this.stop();
          this.expire();
        }
      }
    } finally {
      if (epoch === this.epoch) {
        this.inFlight = false;
        this.queueRenewal();
      }
    }
  }

  stop() {
    this.epoch++;
    this.active = false;
    this.pending = false;
    this.inFlight = false;
    clearTimeout(this.timer);
    clearTimeout(this.renewalTimer);
  }
}
