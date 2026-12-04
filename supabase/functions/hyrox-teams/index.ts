import { createTeamsHandler } from './handler.mjs';
Deno.serve(createTeamsHandler({ env: (name: string) => Deno.env.get(name) }));
