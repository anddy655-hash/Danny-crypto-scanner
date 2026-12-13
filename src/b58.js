const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function encode(buf) {
  let n = BigInt('0x' + (buf.toString('hex') || '0')), s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}
// Returns the 32-byte key as hex, or null if the string is not valid base58.
function decodeToHex(str) {
  let n = 0n;
  for (const ch of str) { const i = ALPHABET.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  let zeros = 0; for (const ch of str) { if (ch === '1') zeros++; else break; }
  return ('00'.repeat(zeros) + (n === 0n ? '' : hex)).padStart(64, '0');
}
module.exports = { encode, decodeToHex };
