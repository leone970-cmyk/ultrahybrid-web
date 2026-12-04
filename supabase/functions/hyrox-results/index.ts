import { createHyroxHandler } from './handler.mjs';

Deno.serve(createHyroxHandler({ env: (key: string) => Deno.env.get(key) }));
