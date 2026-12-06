import { describe, expect, it } from 'vitest';
import { isOnlyLineComments } from '../../../src/routes/request.js';

describe('isOnlyLineComments', () => {
  it('treats a GET body of // lines as no body', () => {
    expect(isOnlyLineComments('// {\n//   "filters": []\n// }\n')).toBe(true);
    expect(isOnlyLineComments('{"filters": []} // trailing')).toBe(false);
    expect(isOnlyLineComments('// note\n{"filters": []}')).toBe(false);
  });
});
