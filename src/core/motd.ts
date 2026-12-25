import { randomBytes } from "node:crypto";
import { DataReader } from "./data.js";
import { Fault, type Store } from "./store.js";

// Maximum UTF-8 bytes in one line, excluding LF and including a CR in CRLF.
const MAX_MOTD_LINE_BYTES = 64 * 1024;
const MOTD_INACTIVITY_TIMEOUT_MS = 30_000;

function timeoutFault() {
  return new Fault(503, "MOTD read timed out");
}

type ChooseIndex = (exclusiveMax: bigint) => bigint;

function withInactivityTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(timeoutFault()),
      MOTD_INACTIVITY_TIMEOUT_MS,
    );
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function randomIndex(exclusiveMax: bigint): bigint {
  const bits = exclusiveMax.toString(2).length;
  const byteCount = Math.ceil(bits / 8);
  const unusedBits = byteCount * 8 - bits;
  for (;;) {
    const bytes = randomBytes(byteCount);
    if (unusedBits) bytes[0]! &= 0xff >>> unusedBits;
    const value = BigInt(`0x${bytes.toString("hex")}`);
    if (value < exclusiveMax) return value;
  }
}

/** Stream data/motd.txt and select one random non-blank line by reservoir sampling. */
export class MotdService {
  private readonly reader: DataReader;
  private inFlight: Promise<string> | undefined;

  constructor(
    store: Store,
    private readonly chooseIndex: ChooseIndex = randomIndex,
  ) {
    this.reader = new DataReader(store);
  }

  read(): Promise<string> {
    if (this.inFlight) return this.inFlight;

    const inFlight = this.readFresh();
    this.inFlight = inFlight;
    const clear = () => {
      if (this.inFlight === inFlight) this.inFlight = undefined;
    };
    void inFlight.then(clear, clear);
    return inFlight;
  }

  private async openBody() {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(timeoutFault());
      }, MOTD_INACTIVITY_TIMEOUT_MS);
    });
    const opening = this.reader.read("motd.txt").then((body) => {
      if (timedOut) body?.destroy();
      return body;
    });
    try {
      return await Promise.race([opening, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async readFresh(): Promise<string> {
    const body = await this.openBody();
    if (!body) return "";

    const pending = Buffer.allocUnsafe(MAX_MOTD_LINE_BYTES);
    let pendingBytes = 0;
    let seen = 0n;
    let selected = "";

    const consider = (bytes: Buffer) => {
      let line = bytes.toString("utf8");
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) return;
      seen++;
      if (this.chooseIndex(seen) === 0n) selected = line;
    };

    const append = (segment: Buffer, complete: boolean) => {
      const lineBytes = pendingBytes + segment.byteLength;
      if (lineBytes > MAX_MOTD_LINE_BYTES)
        throw new Fault(503, "MOTD line exceeds the 64 KiB size limit");

      if (complete) {
        if (pendingBytes > 0) {
          segment.copy(pending, pendingBytes);
          consider(pending.subarray(0, lineBytes));
        } else {
          consider(segment);
        }
        pendingBytes = 0;
      } else if (segment.byteLength > 0) {
        // Copy into fixed-capacity pending storage, never retaining the chunk.
        segment.copy(pending, pendingBytes);
        pendingBytes = lineBytes;
      }
    };

    const consumeBytes = (chunk: Uint8Array) => {
      const bytes = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      let start = 0;
      while (start < bytes.byteLength) {
        const newline = bytes.indexOf(0x0a, start);
        if (newline < 0) {
          append(bytes.subarray(start), false);
          return;
        }
        append(bytes.subarray(start, newline), true);
        start = newline + 1;
      }
    };

    const consumeText = (chunk: string) => {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf("\n", start);
        const end = newline < 0 ? chunk.length : newline;
        const text = chunk.slice(start, end);
        const size = Buffer.byteLength(text, "utf8");
        if (pendingBytes + size > MAX_MOTD_LINE_BYTES)
          throw new Fault(503, "MOTD line exceeds the 64 KiB size limit");
        append(Buffer.from(text, "utf8"), newline >= 0);
        if (newline < 0) return;
        start = newline + 1;
      }
    };

    try {
      const iterator = body[Symbol.asyncIterator]();
      while (true) {
        const result = await withInactivityTimeout(iterator.next());
        if (result.done) break;
        const chunk = result.value;
        if (typeof chunk === "string") consumeText(chunk);
        else if (chunk instanceof Uint8Array) consumeBytes(chunk);
        else throw new Fault(503, "Invalid MOTD stream data");
      }
      if (pendingBytes > 0) consider(pending.subarray(0, pendingBytes));
      return selected;
    } finally {
      if (!body.destroyed) body.destroy();
    }
  }
}
