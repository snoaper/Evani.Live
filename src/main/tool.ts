import { z } from 'zod'
export type StudioTool = ReturnType<typeof tool>
export function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (args: any) => Promise<any>,
) {
  const schema = z.strictObject(shape)
  // Prepare without running so a group of controls can be checked up front.
  const prepare = (args: unknown) => {
    const parsed = schema.safeParse(args)
    if (!parsed.success)
      throw Error(
        parsed.error.issues
          .map((i) => i.path.join('.') + ' ' + i.message)
          .join(', ')
          .slice(0, 500),
      )
    return () => run(parsed.data)
  }
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }),
    prepare,
    async call(args: unknown) {
      return prepare(args)()
    },
  }
}
