const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const MP4Box = require("mp4box");
const muxjs = require("mux.js");

require("../extension/vendor/mp4box-browser.min.js");
const {
  createMseMuxer,
  normalizeTrackTimelines,
} = require("../extension/mse-muxer.js");

function mp4Sources(remux = false) {
  const muxPackage = require.resolve("mux.js/package.json");
  const fixture = path.resolve(
    path.dirname(muxPackage),
    "test",
    "segments",
    "test-segment.ts",
  );
  const input = new Uint8Array(fs.readFileSync(fixture));
  const transmuxer = new muxjs.mp4.Transmuxer({ remux });
  const sources = [];
  transmuxer.on("data", (segment) => {
    sources.push({
      contentType: `${segment.type}/mp4`,
      chunks: [segment.initSegment, segment.data],
    });
  });
  transmuxer.push(input);
  transmuxer.flush();
  return sources;
}

function separatedMp4Sources() {
  return mp4Sources(false);
}

function inspectMp4(bytes) {
  const file = MP4Box.createFile();
  let info;
  let parseError;
  file.onError = (module, message) => {
    parseError = [module, message].filter(Boolean).join(": ");
  };
  file.onReady = (readyInfo) => {
    info = readyInfo;
  };
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  buffer.fileStart = 0;
  file.appendBuffer(buffer);
  file.flush();
  if (parseError) throw new Error(parseError);
  return info;
}

test("packaged browser MP4Box bundle initializes the page muxer", () => {
  assert.equal(typeof global.VideoReplayMP4Box?.createFile, "function");
  assert.equal(
    typeof global.VideoReplayMseMuxer?.muxSeparatedMp4Buffers,
    "function",
  );
});

test("separate fMP4 video and audio buffers are muxed into one playable MP4", () => {
  const sources = [
    ...separatedMp4Sources(),
    { contentType: "audio/mp4", chunks: [] },
  ];
  assert.deepEqual(
    sources
      .filter((source) => source.chunks.length)
      .map((source) => source.contentType)
      .sort(),
    ["audio/mp4", "video/mp4"],
  );

  const { muxSeparatedMp4Buffers } = createMseMuxer(MP4Box);
  const output = muxSeparatedMp4Buffers(sources);
  const info = inspectMp4(output);

  assert.ok(output.byteLength > 0);
  assert.equal(info.videoTracks.length, 1);
  assert.equal(info.audioTracks.length, 1);
  assert.match(info.videoTracks[0].codec, /^avc1/);
  assert.match(info.audioTracks[0].codec, /^mp4a/);
  assert.ok(info.fragment_duration.num / info.fragment_duration.den > 1);
  assert.ok(info.fragment_duration.num / info.fragment_duration.den < 10);
});

test("MSE tracks with a 27-hour decode timestamp are rebased to zero", () => {
  const offsetSeconds = 27 * 60 * 60;
  const videoTimescale = 90_000;
  const audioTimescale = 48_000;
  const videoStart = offsetSeconds * videoTimescale;
  const audioStart = offsetSeconds * audioTimescale + 960;
  const tracks = normalizeTrackTimelines([
    {
      kind: "video",
      track: { timescale: videoTimescale },
      samples: [
        {
          dts: videoStart,
          cts: videoStart + 3000,
          duration: 3000,
        },
        {
          dts: videoStart + 3000,
          cts: videoStart + 6000,
          duration: 3000,
        },
      ],
    },
    {
      kind: "audio",
      track: { timescale: audioTimescale },
      samples: [
        { dts: audioStart, cts: audioStart, duration: 1024 },
        {
          dts: audioStart + 1024,
          cts: audioStart + 1024,
          duration: 1024,
        },
      ],
    },
  ]);

  assert.equal(tracks[0].samples[0].dts, 0);
  assert.equal(tracks[0].samples[0].cts, 3000);
  assert.equal(tracks[1].samples[0].dts, 960);
  assert.equal(tracks[1].samples[0].cts, 960);
  assert.ok(
    Math.max(
      ...tracks.map(
        (track) =>
          Math.max(
            ...track.samples.map((sample) => sample.dts + sample.duration),
          ) / track.track.timescale,
      ),
    ) < 1,
  );
});

test("single-buffer MP4 MSE is remuxed into a short playable timeline", () => {
  const [source] = mp4Sources(true);
  const { normalizeSingleMp4Buffer } = createMseMuxer(MP4Box);
  const output = normalizeSingleMp4Buffer({
    contentType: "video/mp4",
    chunks: source.chunks,
  });
  const info = inspectMp4(output);
  const duration = info.fragment_duration.num / info.fragment_duration.den;

  assert.ok(output.byteLength > 0);
  assert.equal(info.videoTracks.length, 1);
  assert.equal(info.audioTracks.length, 1);
  assert.ok(duration > 1);
  assert.ok(duration < 10);
});

test("split MSE muxing rejects non-MP4 and incomplete track sets", () => {
  const { muxSeparatedMp4Buffers } = createMseMuxer(MP4Box);
  const sources = separatedMp4Sources();

  assert.throws(
    () =>
      muxSeparatedMp4Buffers([
        sources[0],
        { contentType: "audio/webm", chunks: [new Uint8Array([1, 2, 3])] },
      ]),
    /MP4 영상·음성 조각/,
  );
  assert.throws(
    () => muxSeparatedMp4Buffers([sources[0], sources[0]]),
    /음성 조각이 캡처되지 않았습니다/,
  );
  assert.throws(
    () => muxSeparatedMp4Buffers([sources[0], { chunks: [] }]),
    /음성 조각이 캡처되지 않았습니다/,
  );
});
