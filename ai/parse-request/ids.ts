import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeTime(value: number): string {
  let remaining = Math.max(0, Math.floor(value));
  let out = "";
  for (let i = 0; i < 10; i += 1) {
    out = (CROCKFORD[remaining % 32] ?? "0") + out;
    remaining = Math.floor(remaining / 32);
  }
  return out;
}

export function ulid(now: number = Date.now()): string {
  const timePart = encodeTime(now);
  const bytes = randomBytes(16);
  let randomPart = "";
  for (const byte of bytes) {
    randomPart += CROCKFORD[byte % 32] ?? "0";
  }
  return timePart + randomPart;
}
