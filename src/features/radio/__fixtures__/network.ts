import type {
  RadioNetwork,
  RadioRequest,
  RadioResponse,
} from "@melonsmasher/noli-presentation/radio";

export interface RecordedRequest {
  readonly url: string;
  readonly init: RadioRequest;
  readonly at: number;
}

export const json = (body: unknown, status = 200): RadioResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** Never settles until the request aborts, then rejects with the abort reason. */
export const hang = (init: RadioRequest) =>
  new Promise<RadioResponse>((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });

/**
 * A network for tests: every request is recorded with `Date.now()` and answered
 * by `answer`; timers are the (fake or real) global ones.
 */
export function fakeNetwork(
  answer: (url: string, init: RadioRequest) => Promise<RadioResponse>,
): RadioNetwork & { readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  return {
    requests,
    fetch: (url, init) => {
      requests.push({ url, init, at: Date.now() });
      return answer(url, init);
    },
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as number),
  };
}

/** One small in-memory text file (TextFile). */
export function memoryFile(initial: string | null = null) {
  let text = initial;
  return {
    read: () => text,
    write: (next: string) => {
      text = next;
    },
    get text() {
      return text;
    },
  };
}
