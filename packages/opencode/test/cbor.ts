/** The gateway's side of the compact answer, for the tests: the bytes of `application/cbor-seq`. */
export function encode(value: unknown): Buffer {
  if (typeof value === 'number') return head(0, value);
  if (typeof value === 'boolean') return Buffer.from([value ? 0xf5 : 0xf4]);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encode)]);
  // An object is a map whose keys are its fields' numbers.
  const entries = Object.entries(value as object);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([key, field]) => [encode(Number(key)), encode(field)])]);
}

function head(major: number, count: number): Buffer {
  if (count < 24) return Buffer.from([(major << 5) | count]);
  const [size, code] = count < 0x100 ? [1, 24] : count < 0x10000 ? [2, 25] : [4, 26];
  const bytes = Buffer.alloc(1 + size!);
  bytes[0] = (major << 5) | code!;
  bytes.writeUIntBE(count, 1, size!);
  return bytes;
}
