const assert = require("node:assert/strict");
const test = require("node:test");

const {
  captureProgressView,
  formatBytes,
  formatDuration,
  normalizedPercent,
} = require("../extension/capture-progress.js");

test("capture progress formats known duration, bytes, and percentage", () => {
  const item = {
    kind: "runtime",
    captureId: "mse-1",
    capturedBytes: 12 * 1024 * 1024,
    capturedSeconds: 30,
    totalSeconds: 120,
    capturePercent: 25,
  };
  const view = captureProgressView(item);

  assert.equal(view.percent, 25);
  assert.equal(view.state, "capturing");
  assert.match(view.label, /캡처 25%/);
  assert.match(view.label, /0:30 \/ 2:00/);
  assert.match(view.label, /12.0 MB/);
});

test("capture progress remains useful when total duration is unavailable", () => {
  const view = captureProgressView({
    kind: "runtime",
    captureId: "mse-1",
    capturedBytes: 1536,
    capturedSeconds: 4.2,
    totalSeconds: 0,
    capturePercent: null,
  });

  assert.equal(view.percent, null);
  assert.match(view.label, /전체 길이 계산 중/);
  assert.match(view.label, /1.5 KB/);
});

test("completed, truncated, and encrypted capture states are explicit", () => {
  assert.deepEqual(
    captureProgressView({
      kind: "runtime",
      captureId: "blob-1",
      capturedBytes: 2048,
      captureComplete: true,
    }),
    {
      label: "캡처 완료 · 2.0 KB",
      percent: 100,
      state: "complete",
    },
  );
  assert.equal(
    captureProgressView({
      kind: "runtime",
      captureId: "mse-1",
      captureTruncated: true,
    }).state,
    "error",
  );
  assert.equal(
    captureProgressView({
      kind: "runtime",
      captureId: "mse-1",
      captureEncrypted: true,
    }).state,
    "error",
  );
});

test("capture progress helpers clamp invalid values", () => {
  assert.equal(formatBytes(-10), "0 B");
  assert.equal(formatDuration(3661.8), "1:01:01");
  assert.equal(normalizedPercent({ capturePercent: 180 }), 99.9);
  assert.equal(normalizedPercent({ capturePercent: null }), null);
  assert.equal(normalizedPercent({ captureComplete: true }), 100);
});
