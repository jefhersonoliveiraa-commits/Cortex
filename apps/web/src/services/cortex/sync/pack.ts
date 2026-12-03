/** Córtex sync: project JSON travels gzipped and base64-encoded. */

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** gzip + base64 (a 2 MB project JSON becomes ~250 KB). */
export async function packText(text: string): Promise<string> {
  const plain = new TextEncoder().encode(text);
  if (typeof CompressionStream === "undefined") return toBase64(plain);
  const stream = new Response(plain).body!.pipeThrough(new CompressionStream("gzip"));
  return toBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
}
export async function unpackText(data: string): Promise<string> {
  const bytes = fromBase64(data);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }
  return new TextDecoder().decode(bytes);
}

