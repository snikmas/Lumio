import {z} from 'zod/v4'

export function actionReceiptSchema<S extends z.ZodType>(data: S) {
  return z.object({
    id: z.string(), operation: z.string().optional(), state: z.string(), created_at: z.string().optional(),
    // The receipt envelope is heterogeneous; the supplied domain schema validates success data below.
    result: z.union([
      z.object({ok: z.literal(true), data: z.unknown()}).refine(value => Object.hasOwn(value, 'data')),
      z.object({ok: z.literal(false), error: ErrorSchema}),
    ]).nullable(),
  }).transform((receipt, context) => {
    if (receipt.result === null) return {...receipt, result: null}
    if (!receipt.result.ok) return {...receipt, result: receipt.result}
    const parsed = data.safeParse(receipt.result.data)
    if (!parsed.success) {
      context.addIssue({code: 'custom', path: ['result', 'data'], message: 'Invalid action result'})
      return z.NEVER
    }
    return {...receipt, result: {ok: true as const, data: parsed.data}}
  })
}

export const ErrorSchema = z.object({code: z.string(), message: z.string()})

export type ResponseOf<S extends z.ZodType> = z.output<S>
