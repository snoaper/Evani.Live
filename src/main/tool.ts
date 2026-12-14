import { z } from 'zod'
export type StudioTool = ReturnType<typeof tool>
export function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (args: any) => Promise<any>,
) {
  const schema = z.strictObject(shape)
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }),
    async call(args: unknown) {
      const parsed = schema.safeParse(args)
      if (!parsed.success)
        throw Error(
          parsed.error.issues
            .map((i) => i.path.join('.') + ' ' + i.message)
            .join(', ')
            .slice(0, 500),
        )
      return run(parsed.data)
    },
  }
}
