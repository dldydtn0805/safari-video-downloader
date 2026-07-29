const assert = require("node:assert/strict");
const test = require("node:test");

const {
  CHUNK_BYTES,
  decodeChunk,
  nextChunkLength,
  normalizedMetadata,
} = require("../extension/capture-transfer.js");

test("capture metadata accepts playable MP4 and sanitizes the file name", () => {
  assert.deepEqual(
    normalizedMetadata({
      ok: true,
      byteLength: 1024,
      contentType: "application/mp4",
      fileName: "folder/captured.mp4",
    }),
    {
      byteLength: 1024,
      contentType: "video/mp4",
      fileName: "folder_captured.mp4",
    },
  );
});

test("capture transfer uses bounded chunks and decodes their bytes", () => {
  assert.equal(nextChunkLength(CHUNK_BYTES + 10), CHUNK_BYTES);
  assert.equal(nextChunkLength(10), 10);

  const bytes = decodeChunk(
    {
      ok: true,
      offset: 4,
      byteLength: 5,
      data: Buffer.from("video").toString("base64"),
      done: true,
    },
    4,
    5,
  );
  assert.equal(Buffer.from(bytes).toString(), "video");
});

test("capture transfer rejects empty, unsupported, reordered, and damaged data", () => {
  assert.throws(
    () =>
      normalizedMetadata({
        ok: true,
        byteLength: 0,
        contentType: "video/mp4",
      }),
    /비어 있습니다/,
  );
  assert.throws(
    () =>
      normalizedMetadata({
        ok: true,
        byteLength: 10,
        contentType: "video/quicktime",
      }),
    /지원하지 않는/,
  );
  assert.throws(
    () =>
      decodeChunk(
        {
          ok: true,
          offset: 5,
          byteLength: 1,
          data: "AA==",
        },
        0,
        1,
      ),
    /순서/,
  );
  assert.throws(
    () =>
      decodeChunk(
        {
          ok: true,
          offset: 0,
          byteLength: 2,
          data: "AA==",
        },
        0,
        2,
      ),
    /손상/,
  );
});
