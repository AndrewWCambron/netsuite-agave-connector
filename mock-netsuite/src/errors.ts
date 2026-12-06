import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  404: 'Not Found',
  405: 'Method Not Allowed',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

const TYPES: Record<number, string> = {
  400: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.1',
  401: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2',
  404: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.5',
  405: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.6',
  429: 'https://www.rfc-editor.org/rfc/rfc6585.html#section-4',
  500: 'https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.1',
};

export interface NsErrorBody {
  type: string;
  title: string;
  status: number;
  'o:errorDetails': Array<{ detail: string; 'o:errorCode': string; 'o:errorPath'?: string }>;
}

export function nsErrorBody(status: number, code: string, detail: string, path?: string): NsErrorBody {
  return {
    type: TYPES[status] ?? TYPES[500] ?? '',
    title: TITLES[status] ?? 'Error',
    status,
    'o:errorDetails': [{ detail, 'o:errorCode': code, ...(path !== undefined ? { 'o:errorPath': path } : {}) }],
  };
}

/** Responds in NetSuite's REST error format (application/vnd.oracle.resource+json; type=error). */
export function nsError(c: Context, status: number, code: string, detail: string, path?: string): Response {
  c.header('Content-Type', 'application/vnd.oracle.resource+json; type=error; charset=UTF-8');
  return c.body(JSON.stringify(nsErrorBody(status, code, detail, path)), status as ContentfulStatusCode);
}
