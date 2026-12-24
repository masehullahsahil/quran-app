/**
 * Muaalem's own line to our server.
 *
 * The app's client joins requests made at the same moment into one, which
 * returns when the slowest is done. Muaalem on that line could hold up the
 * tutor's answer, so it has a separate one that never joins anything.
 */
import { createTRPCClient, httpLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";
import type { Hear } from "./muaalemLive";

const client = createTRPCClient<AppRouter>({
  links: [httpLink({
    url: "/api/trpc",
    transformer: superjson,
    fetch: (input, init) => globalThis.fetch(input, { ...(init ?? {}), credentials: "include" }),
  })],
});

export const muaalemServer = {
  available: (): Promise<boolean> => client.muaalemLive.available.query().then((answer) => answer.available, () => false),
  hear: ((input) => client.muaalemLive.hear.mutate(input)) as Hear,
};
