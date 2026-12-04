// Find a light paper silhouette at preview resolution. Work on the full image only
// after detecting a complete quadrilateral away from the edges of the frame.
export function findReceiptCorners({ data, width, height }) {
  const pixels = width * height;
  const light = new Uint8Array(pixels);
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < pixels; i++) {
    const offset = i * 4;
    const level = (data[offset] * 77 + data[offset + 1] * 150 + data[offset + 2] * 29) >> 8;
    light[i] = level;
    histogram[level]++;
    sum += level;
  }

  let threshold = 0;
  let score = 0;
  let darkCount = 0;
  let darkSum = 0;
  for (let level = 0; level < histogram.length - 1; level++) {
    darkCount += histogram[level];
    darkSum += level * histogram[level];
    const brightCount = pixels - darkCount;
    if (darkCount < pixels * 0.05 || brightCount < pixels * 0.05) continue;
    const contrast = (sum - darkSum) / brightCount - darkSum / darkCount;
    const separation = darkCount * brightCount * contrast ** 2;
    if (separation > score) {
      score = separation;
      threshold = level;
    }
  }
  if (!score) return;
  const paperLevel = Math.max(145, threshold + 1);
  const queue = new Int32Array(pixels);
  let largest = 0;
  let corners;
  let touchesFrame;
  for (let start = 0; start < pixels; start++) {
    if (light[start] < paperLevel) continue;
    queue[0] = start;
    light[start] = 0;
    let size = 1;
    let touches = false;
    const extremes = [Infinity, Infinity, Infinity, Infinity];
    const points = [];
    for (let head = 0; head < size; head++) {
      const position = queue[head];
      const x = position % width;
      const y = Math.floor(position / width);
      if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2) touches = true;
      const values = [x + y, y - x, -x - y, x - y];
      for (let i = 0; i < values.length; i++) {
        if (values[i] < extremes[i]) {
          extremes[i] = values[i];
          points[i] = { x, y };
        }
      }
      if (x > 0 && light[position - 1] >= paperLevel) {
        queue[size++] = position - 1;
        light[position - 1] = 0;
      }
      if (x < width - 1 && light[position + 1] >= paperLevel) {
        queue[size++] = position + 1;
        light[position + 1] = 0;
      }
      if (y > 0 && light[position - width] >= paperLevel) {
        queue[size++] = position - width;
        light[position - width] = 0;
      }
      if (y < height - 1 && light[position + width] >= paperLevel) {
        queue[size++] = position + width;
        light[position + width] = 0;
      }
    }
    if (size > largest) {
      largest = size;
      corners = points;
      touchesFrame = touches;
    }
  }

  if (!corners || touchesFrame || largest < pixels * 0.07) return;
  let area = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0 ||
        Math.hypot(a.x - b.x, a.y - b.y) < Math.min(width, height) * 0.12) return;
    area += (a.x * b.y - a.y * b.x) / 2;
  }
  if (largest >= area * 0.70 && largest <= area * 1.12) return corners;
}

export function cropReceipt(source) {
  const sampleScale = Math.min(1, 240 / Math.max(source.width, source.height));
  const sample = document.createElement('canvas');
  sample.width = Math.max(1, Math.round(source.width * sampleScale));
  sample.height = Math.max(1, Math.round(source.height * sampleScale));
  const preview = sample.getContext('2d');
  preview.drawImage(source, 0, 0, sample.width, sample.height);
  const corners = findReceiptCorners(preview.getImageData(0, 0, sample.width, sample.height));
  if (!corners) return;
  return straightenReceipt(source, corners.map(({ x, y }) => ({
    x: (x + 0.5) * source.width / sample.width,
    y: (y + 0.5) * source.height / sample.height,
  })));
}

export function straightenReceipt(source, corners) {
  const [a, b, c, d] = corners;
  if (corners.some((point, i) => {
    const next = corners[(i + 1) % 4];
    const after = corners[(i + 2) % 4];
    return (next.x - point.x) * (after.y - next.y) <= (next.y - point.y) * (after.x - next.x);
  })) return;
  const length = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const result = document.createElement('canvas');
  result.width = Math.min(2000, Math.round(Math.max(length(a, b), length(d, c))));
  result.height = Math.min(2000, Math.round(Math.max(length(a, d), length(b, c))));

  // Map the output rectangle to the four corners using a projective transform.
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  const denominator = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(denominator) < 1) return;
  const g = (dx3 * dy2 - dx2 * dy3) / denominator;
  const h = (dx1 * dy3 - dx3 * dy1) / denominator;
  const horizontal = { x: b.x - a.x + g * b.x, y: b.y - a.y + g * b.y };
  const vertical = { x: d.x - a.x + h * d.x, y: d.y - a.y + h * d.y };
  const input = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
  const context = result.getContext('2d');
  const output = context.createImageData(result.width, result.height);
  for (let row = 0; row < result.height; row++) {
    const v = (row + 0.5) / result.height;
    for (let col = 0; col < result.width; col++) {
      const u = (col + 0.5) / result.width;
      const divisor = 1 + g * u + h * v;
      const x = Math.max(0, Math.min(source.width - 1, Math.floor((a.x + horizontal.x * u + vertical.x * v) / divisor)));
      const y = Math.max(0, Math.min(source.height - 1, Math.floor((a.y + horizontal.y * u + vertical.y * v) / divisor)));
      const from = (y * source.width + x) * 4;
      const to = (row * result.width + col) * 4;
      output.data[to] = input[from];
      output.data[to + 1] = input[from + 1];
      output.data[to + 2] = input[from + 2];
      output.data[to + 3] = 255;
    }
  }
  context.putImageData(output, 0, 0);
  return result;
}
