import assert from 'node:assert/strict';
import test from 'node:test';
import { findReceiptCorners } from '../dist/receipt-autocrop.js';

function frame(width, height, paper) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data.fill(paper(x, y) ? 235 : 45, offset, offset + 3);
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
}

test('finds the four corners of a receipt viewed at an angle', () => {
  const image = frame(160, 120, (x, y) => y >= 15 && y <= 100 &&
    x >= 45 - (y - 15) / 5 && x <= 104 + (y - 15) / 6 &&
    !(x > 55 && x < 90 && y > 30 && y < 36));
  assert.deepEqual(findReceiptCorners(image), [
    { x: 45, y: 15 }, { x: 104, y: 15 }, { x: 118, y: 100 }, { x: 28, y: 100 },
  ]);
});

test('keeps the original when the paper touches the frame or is indistinct', () => {
  assert.equal(findReceiptCorners(frame(160, 120, (x, y) => x < 85 && y > 15 && y < 105)), undefined);
  assert.equal(findReceiptCorners(frame(160, 120, () => true)), undefined);
});
