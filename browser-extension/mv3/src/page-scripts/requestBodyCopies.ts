import { utf8ByteLength } from "common/networkRecordingProtocol";

// Copies of non-POST request bodies, taken when the page sends them, for the body recorder to read
// when the SDK reports the call. Calls are matched by method and URL, like FetchStarts: once a key
// has had two calls in flight with different bodies, none of those calls answers.

export interface RequestBodyCopy {
  text?: string;
  size: number;
  truncated?: boolean;
}

interface Slot {
  key: string;
  at: number;
  settled: boolean;
  ambiguous: boolean;
  copy?: RequestBodyCopy;
}

export const REQUEST_BODY_COPY_CAP = 2 * 1024 * 1024;
const MAX_SLOTS = 32;
const MAX_TEXT_CHARS = 16 * 1024 * 1024;
const SLOT_TTL_MS = 60 * 1000;

export const shouldCopyRequestBody = (method: string): boolean =>
  !["GET", "HEAD", "POST"].includes(String(method || "GET").toUpperCase());

export const copyFromText = (text: string): RequestBodyCopy => {
  const size = utf8ByteLength(text);
  return size > REQUEST_BODY_COPY_CAP ? { size, truncated: true } : { text, size };
};

const sameCopy = (a?: RequestBodyCopy, b?: RequestBodyCopy): boolean =>
  !!a && !!b && a.size === b.size && a.text === b.text && !!a.truncated === !!b.truncated;

export interface CopySlot {
  settle: (copy: RequestBodyCopy | undefined) => void;
  drop: () => void;
}

const INERT_SLOT: CopySlot = { settle: () => {}, drop: () => {} };

export class RequestBodyCopies {
  private readonly slots: Slot[] = [];
  private textChars = 0;
  private closed = false;

  constructor(private readonly now: () => number) {}

  begin(key: string): CopySlot {
    if (this.closed) return INERT_SLOT;
    this.prune();
    const slot: Slot = { key, at: this.now(), settled: false, ambiguous: false };
    this.slots.push(slot);
    return {
      settle: (copy) => {
        if (slot.settled) return;
        slot.settled = true;
        if (!this.slots.includes(slot) || !copy) return;
        const chars = copy.text?.length ?? 0;
        if (this.textChars + chars > MAX_TEXT_CHARS) return;
        this.textChars += chars;
        slot.copy = copy;
      },
      drop: () => this.remove(slot),
    };
  }

  /** The copy for the call the SDK just reported under `key`, if it can be told apart. */
  take(key: string): RequestBodyCopy | undefined {
    const matching = this.slots.filter((slot) => slot.key === key);
    if (!matching.length) return undefined;
    const [oldest] = matching;
    if (matching.some((slot) => !sameCopy(slot.copy, oldest.copy))) {
      matching.forEach((slot) => {
        slot.ambiguous = true;
      });
    }
    this.remove(oldest);
    return oldest.ambiguous ? undefined : oldest.copy;
  }

  /** The page's capture stopped, or its recording did not ask for details: keep nothing from now on. */
  close(): void {
    this.closed = true;
    this.slots.splice(0);
    this.textChars = 0;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get size(): number {
    return this.slots.length;
  }

  private prune(): void {
    const cutoff = this.now() - SLOT_TTL_MS;
    while (this.slots.length && (this.slots[0].at < cutoff || this.slots.length >= MAX_SLOTS)) {
      this.remove(this.slots[0]);
    }
  }

  private remove(slot: Slot): void {
    const index = this.slots.indexOf(slot);
    if (index === -1) return;
    this.slots.splice(index, 1);
    this.textChars -= slot.copy?.text?.length ?? 0;
  }
}
