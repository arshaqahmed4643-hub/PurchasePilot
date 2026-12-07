export const imageSignatures = {
  'image/jpeg': bytes => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  'image/gif': bytes => ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)),
  'image/bmp': bytes => bytes.length >= 26 && bytes.toString('ascii', 0, 2) === 'BM',
  'image/avif': bytes => {
    if (bytes.length < 16 || bytes.toString('ascii', 4, 8) !== 'ftyp') return false;
    const end = Math.min(bytes.readUInt32BE(0), bytes.length, 128);
    if (end < 16) return false;
    for (let offset = 8; offset + 4 <= end; offset += 4) {
      if (offset !== 12 && ['avif', 'avis'].includes(bytes.toString('ascii', offset, offset + 4))) return true;
    }
    return false;
  },
};
