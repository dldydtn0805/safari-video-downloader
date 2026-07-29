const assert = require("node:assert/strict");
const test = require("node:test");

const {
  isValidDownloadMessage,
  normalizedFileName,
  triggerDownload,
} = require("../extension/download-frame.js");

test("download frame accepts only extension-created Blob download requests", () => {
  assert.equal(
    isValidDownloadMessage({
      type: "VIDEO_REPLAY_DOWNLOAD",
      requestId: "request-1",
      url: "blob:safari-web-extension://example/video",
      fileName: "capture.mp4",
    }),
    true,
  );
  assert.equal(
    isValidDownloadMessage({
      type: "VIDEO_REPLAY_DOWNLOAD",
      requestId: "request-2",
      url: "https://media.example/video.mp4",
      fileName: "capture.mp4",
    }),
    false,
  );
});

test("download frame keeps the parent page alive and clicks a named Blob link", () => {
  const appended = [];
  const link = {
    clickCount: 0,
    click() {
      this.clickCount += 1;
    },
    remove() {},
  };
  const documentRef = {
    body: {
      append(value) {
        appended.push(value);
      },
    },
    createElement(tagName) {
      assert.equal(tagName, "a");
      return link;
    },
  };
  const scheduled = [];

  const fileName = triggerDownload(
    documentRef,
    {
      type: "VIDEO_REPLAY_DOWNLOAD",
      requestId: "request-3",
      url: "blob:safari-web-extension://example/video",
      fileName: "../captured:video.mp4",
    },
    (callback, delay) => scheduled.push({ callback, delay }),
  );

  assert.equal(fileName, ".._captured_video.mp4");
  assert.equal(link.href, "blob:safari-web-extension://example/video");
  assert.equal(link.download, ".._captured_video.mp4");
  assert.equal(link.hidden, true);
  assert.equal(link.clickCount, 1);
  assert.deepEqual(appended, [link]);
  assert.equal(scheduled[0].delay, 60_000);
});

test("download frame normalizes unsafe or empty file names", () => {
  assert.equal(normalizedFileName('a/b:c*?"<>|.mp4'), "a_b_c______.mp4");
  assert.equal(normalizedFileName("   "), "video.mp4");
});
