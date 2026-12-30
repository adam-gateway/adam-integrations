// What the stand-ins for the gateway read of a call, for the tests in real programs (`real.ts` of the three plugins).
import type { Server } from 'node:http';

export type Item = { type: string; role?: string; content?: unknown; [field: string]: unknown };
export type Body = {
  model: string;
  input: Item[];
  store?: boolean;
  tools?: 'previous' | { name: string }[];
  previous_response_id?: string;
  reasoning?: { effort?: string };
};
export type Call = { url: string; key: string | undefined; body?: Body; packed?: boolean };
export type Turn = Call & { body: Body };

/** The calls to the Responses API: the others have no body. */
export const isTurn = (call: Call): call is Turn => call.body !== undefined;

/** Where a server that listens on this machine answers. */
export function originOf(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server does not listen');
  return `http://127.0.0.1:${address.port}`;
}
