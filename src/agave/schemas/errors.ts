import { z } from 'zod';

export const ErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    source_error: z.string().optional(),
  }),
});

export type ErrorBody = z.infer<typeof ErrorBody>;
