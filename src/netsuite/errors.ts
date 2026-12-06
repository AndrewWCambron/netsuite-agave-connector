/**
 * Errors from NetSuite calls. `message` holds only status and code: NetSuite's `detail`
 * can quote record values, so it stays in `detail` and is never logged.
 */
/** NetSuite's error code when a create repeats an externalId. (verify the code in a real account) */
export const DUPLICATE_RECORD_CODE = 'DUP_RCRD';

export function isDuplicateRecord(err: unknown): boolean {
  return err instanceof NetSuiteError && err.status === 400 && err.code === DUPLICATE_RECORD_CODE;
}

export class NetSuiteError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string;
  readonly path: string | null;
  /** Raw Retry-After header, when NetSuite sent one. */
  readonly retryAfter: string | null;

  constructor(status: number, code: string | null, detail: string, path: string | null = null, retryAfter: string | null = null) {
    super(`NetSuite responded ${status}${code ? ` ${code}` : ''}`);
    this.name = 'NetSuiteError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.path = path;
    this.retryAfter = retryAfter;
  }
}

/** status 0 marks a network failure (no HTTP response). */
export const NETWORK_ERROR_STATUS = 0;

/** Thrown when the request budget would be exceeded before NetSuite answers. */
export class DeadlineExceededError extends Error {
  constructor() {
    super('Request budget exceeded before NetSuite answered');
    this.name = 'DeadlineExceededError';
  }
}

interface NsErrorPayload {
  title?: unknown;
  'o:errorDetails'?: Array<{ detail?: unknown; 'o:errorCode'?: unknown; 'o:errorPath'?: unknown }>;
}

export async function parseNetSuiteError(res: Response): Promise<NetSuiteError> {
  const retryAfter = res.headers.get('Retry-After');
  let text = '';
  try {
    text = await res.text();
  } catch {
    // Body unreadable: fall through with what we have.
  }
  try {
    const payload = JSON.parse(text) as NsErrorPayload;
    const first = payload['o:errorDetails']?.[0];
    if (first) {
      return new NetSuiteError(
        res.status,
        typeof first['o:errorCode'] === 'string' ? first['o:errorCode'] : null,
        typeof first.detail === 'string' ? first.detail : '',
        typeof first['o:errorPath'] === 'string' ? first['o:errorPath'] : null,
        retryAfter,
      );
    }
    if (typeof payload.title === 'string') return new NetSuiteError(res.status, null, payload.title, null, retryAfter);
  } catch {
    // Not JSON (gateway pages, empty bodies).
  }
  return new NetSuiteError(res.status, null, text.slice(0, 500) || res.statusText, null, retryAfter);
}
