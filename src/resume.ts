// Bridges a lost connection. Progress is never taken from a page, so the server keeps what a
// player had for a few minutes after they drop, in this process's memory only. The page holds a
// random ticket (in memory too) that gets it back once. This is not a save: closing the page
// loses the ticket.
import { randomUUID } from "crypto";
import { RESUME_MS } from "./constants.js";

interface Held<T> {
  by: object; // the session it belongs to: a newer one with the same ticket takes over
  account: string; // whose progress it is, "" = a guest's
  read: () => T;
  timer?: NodeJS.Timeout;
}
const held = new Map<string, Held<any>>();

export const newTicket = () => randomUUID();

// While connected: a page can be back before the server notices that its old link died.
export function track<T>(ticket: string, by: object, account: string, read: () => T): void {
  clearTimeout(held.get(ticket)?.timer);
  held.set(ticket, { by, account, read });
}

// The player left: keep what they had for a while.
export function park(ticket: string, by: object): void {
  const h = held.get(ticket);
  if (h?.by !== by) return;
  const last = h.read();
  h.read = () => last;
  h.timer = setTimeout(() => held.get(ticket) === h && held.delete(ticket), RESUME_MS);
  h.timer.unref();
}

// Works once. A guest's progress may go to the account they signed in to; an account's only to itself.
export function take<T>(ticket: unknown, account: string): T | null {
  const h = typeof ticket === "string" ? held.get(ticket) : undefined;
  if (!h || (h.account && h.account !== account)) return null;
  clearTimeout(h.timer);
  held.delete(ticket as string);
  return h.read();
}
