const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const muxjs = require("mux.js");
const muxjsBrowserBundle = require("mux.js/dist/mux-mp4.min.js");

const {
  chooseHighestBandwidthVariant,
  detectSegmentContainer,
  outputFileName,
  parseAttributeList,
  parseHlsPlaylist,
  transmuxTransportStream,
  validateHlsPlaylist,
} = require("../extension/player-core.js");

test("HLS attribute lists preserve quoted commas", () => {
  assert.deepEqual(
    parseAttributeList(
      'BANDWIDTH=3200000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080',
    ),
    {
      BANDWIDTH: "3200000",
      CODECS: "avc1.640028,mp4a.40.2",
      RESOLUTION: "1920x1080",
    },
  );
});

test("master HLS playlists resolve variants and choose the highest bandwidth", () => {
  const playlist = parseHlsPlaylist(
    `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1920x1080
../high/index.m3u8`,
    "https://media.example/path/master.m3u8?token=abc",
  );

  assert.equal(playlist.type, "master");
  assert.equal(playlist.variants.length, 2);
  assert.deepEqual(
    chooseHighestBandwidthVariant(playlist.variants),
    playlist.variants[1],
  );
  assert.equal(
    playlist.variants[1].url,
    "https://media.example/high/index.m3u8",
  );
});

test("media HLS playlists report safe-save boundaries", () => {
  const playlist = parseHlsPlaylist(
    `#EXTM3U
#EXT-X-MAP:URI="init.mp4"
#EXT-X-KEY:METHOD=AES-128,URI="key"
#EXT-X-BYTERANGE:1024@0
#EXT-X-DISCONTINUITY
#EXTINF:4,
segment-1.m4s
#EXT-X-ENDLIST`,
    "https://media.example/vod/index.m3u8",
  );

  assert.equal(playlist.type, "media");
  assert.equal(playlist.initSegmentUrl, "https://media.example/vod/init.mp4");
  assert.equal(
    playlist.segments[0].url,
    "https://media.example/vod/segment-1.m4s",
  );
  assert.equal(playlist.hasEndList, true);
  assert.equal(playlist.hasByteRange, true);
  assert.equal(playlist.hasDiscontinuity, true);
  assert.deepEqual(playlist.encryptionMethods, ["AES-128"]);
  assert.throws(() => validateHlsPlaylist(playlist), /암호화된 HLS/);
});

test("only finite, continuous, unencrypted HLS media is accepted", () => {
  const safePlaylist = parseHlsPlaylist(
    `#EXTM3U
#EXTINF:4,
segment-1.ts
#EXT-X-ENDLIST`,
    "https://media.example/vod/index.m3u8",
  );
  assert.doesNotThrow(() => validateHlsPlaylist(safePlaylist));

  assert.throws(
    () => validateHlsPlaylist({ ...safePlaylist, hasEndList: false }),
    /라이브 HLS/,
  );
  assert.throws(
    () => validateHlsPlaylist({ ...safePlaylist, segments: [] }),
    /영상 조각이 없습니다/,
  );
});

test("segment container detection distinguishes fMP4 and MPEG-TS", () => {
  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
  const transportStream = new Uint8Array(377);
  transportStream[0] = 0x47;
  transportStream[188] = 0x47;
  transportStream[376] = 0x47;

  assert.equal(detectSegmentContainer(mp4), "fmp4");
  assert.equal(detectSegmentContainer(transportStream), "mpegts");
  assert.equal(detectSegmentContainer(new Uint8Array([1, 2, 3])), "unknown");
});

test("MPEG-TS is transmuxed into initialization and MP4 media parts", () => {
  const muxPackage = require.resolve("mux.js/package.json");
  const fixture = path.resolve(
    path.dirname(muxPackage),
    "test",
    "segments",
    "test-segment.ts",
  );
  const input = new Uint8Array(fs.readFileSync(fixture));
  const parts = transmuxTransportStream([input], muxjs);

  assert.equal(detectSegmentContainer(parts[0]), "fmp4");
  assert.ok(parts[0].byteLength > 0);
  assert.ok(parts.slice(1).some((part) => part.byteLength > 0));
});

test("packaged browser mux.js export shape transmuxes MPEG-TS", () => {
  const muxPackage = require.resolve("mux.js/package.json");
  const fixture = path.resolve(
    path.dirname(muxPackage),
    "test",
    "segments",
    "test-segment.ts",
  );
  const input = new Uint8Array(fs.readFileSync(fixture));

  assert.equal(typeof muxjsBrowserBundle.Transmuxer, "function");
  assert.equal(muxjsBrowserBundle.mp4, undefined);
  const parts = transmuxTransportStream([input], muxjsBrowserBundle);

  assert.equal(detectSegmentContainer(parts[0]), "fmp4");
  assert.ok(parts.slice(1).some((part) => part.byteLength > 0));
});

test("download file names are sanitized and converted to the output format", () => {
  assert.equal(outputFileName("movie/master.m3u8", "mp4"), "movie-master.mp4");
  assert.equal(outputFileName("", "webm"), "video.webm");
});
