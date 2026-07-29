const assert = require("node:assert/strict");
const test = require("node:test");

const {
  captureSpeedAction,
  createCaptureSpeedController,
  maximumPlaybackRate,
} = require("../extension/capture-speed.js");

class FakeVideo {
  constructor({ defaultPlaybackRate = 1, playbackRate = 1 } = {}) {
    this.defaultPlaybackRate = defaultPlaybackRate;
    this.paused = true;
    this.playCalls = 0;
    this.playbackRate = playbackRate;
  }

  play() {
    this.paused = false;
    this.playCalls += 1;
    return Promise.resolve();
  }
}

class FakeDocument {
  constructor(videos = []) {
    this.listeners = new Map();
    this.videos = videos;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, target) {
    this.listeners.get(type)?.forEach((listener) => listener({ target, type }));
  }

  querySelectorAll(selector) {
    return selector === "video" ? this.videos : [];
  }
}

test("16x capture speed starts playback and restores every original rate", () => {
  const firstVideo = new FakeVideo({
    defaultPlaybackRate: 1.25,
    playbackRate: 1.5,
  });
  const secondVideo = new FakeVideo();
  const documentRef = new FakeDocument([firstVideo, secondVideo]);
  const changes = [];
  const controller = createCaptureSpeedController({
    documentRef,
    isVideoElement: (element) => element instanceof FakeVideo,
    onChange: (change) => changes.push(change),
  });

  const started = controller.start("mse-1", 16);
  assert.deepEqual(
    {
      active: started.active,
      appliedVideos: started.appliedVideos,
      pausedVideos: started.pausedVideos,
      playbackRate: started.playbackRate,
    },
    {
      active: true,
      appliedVideos: 2,
      pausedVideos: 2,
      playbackRate: 16,
    },
  );
  assert.equal(firstVideo.playbackRate, 16);
  assert.equal(firstVideo.defaultPlaybackRate, 16);
  assert.equal(firstVideo.playCalls, 1);
  assert.equal(secondVideo.playbackRate, 16);

  const stopped = controller.finish("mse-1");
  assert.equal(stopped.restoredVideos, 2);
  assert.equal(firstVideo.playbackRate, 1.5);
  assert.equal(firstVideo.defaultPlaybackRate, 1.25);
  assert.equal(secondVideo.playbackRate, 1);
  assert.deepEqual(
    changes.map((change) => [change.active, change.playbackRate]),
    [
      [true, 16],
      [false, 1],
    ],
  );
});

test("capture speed is enforced again when a page resets playbackRate", () => {
  const video = new FakeVideo();
  const documentRef = new FakeDocument([video]);
  const controller = createCaptureSpeedController({
    documentRef,
    isVideoElement: (element) => element instanceof FakeVideo,
  });

  controller.start("mse-1", 16);
  video.playbackRate = 1;
  documentRef.dispatch("ratechange", video);

  assert.equal(video.playbackRate, 16);
});

test("capture speed controls only appear for active, safe MSE captures", () => {
  const item = {
    kind: "runtime",
    format: "MSE",
    replayable: true,
    captureId: "mse-1",
  };

  assert.deepEqual(captureSpeedAction(item), {
    label: "16배속 캡처",
    playbackRate: maximumPlaybackRate,
  });
  assert.deepEqual(captureSpeedAction({ ...item, captureSpeedActive: true }), {
    label: "1배속 복원",
    playbackRate: 1,
  });
  assert.equal(captureSpeedAction({ ...item, captureComplete: true }), null);
  assert.equal(captureSpeedAction({ ...item, captureEncrypted: true }), null);
  assert.equal(captureSpeedAction({ ...item, format: "BLOB" }), null);
});

test("capture speed reports a useful error when no video exists", () => {
  const controller = createCaptureSpeedController({
    documentRef: new FakeDocument(),
    isVideoElement: (element) => element instanceof FakeVideo,
  });

  assert.deepEqual(controller.start("mse-1", 16), {
    ok: false,
    error: "이 프레임에서 재생 중인 영상을 찾지 못했습니다.",
  });
});
