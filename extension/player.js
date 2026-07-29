const api = globalThis.browser ?? globalThis.chrome;
const core = globalThis.VideoReplayCore;
const captureTransfer = globalThis.CaptureTransfer;
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;

const titleElement = document.querySelector("#title");
const formatElement = document.querySelector("#format");
const player = document.querySelector("#player");
const emptyState = document.querySelector("#empty-state");
const statusElement = document.querySelector("#status");
const detailElement = document.querySelector("#detail");
const progress = document.querySelector("#progress");
const progressLabel = document.querySelector("#progress-label");
const download = document.querySelector("#download");
const downloadFrame = document.querySelector("#download-frame");
const retry = document.querySelector("#retry");

let objectUrl = "";
let outputFileName = "";
let downloadedBytes = 0;
let expectedBytes = 0;
let downloadRequestId = "";
let downloadAckTimer = null;

function setStatus(status, detail = "") {
  statusElement.textContent = status;
  if (detail) detailElement.textContent = detail;
}

function updateProgress(label = "") {
  progressLabel.textContent =
    label || (downloadedBytes ? core.formatBytes(downloadedBytes) : "");
  if (expectedBytes > 0) {
    progress.max = expectedBytes;
    progress.value = Math.min(downloadedBytes, expectedBytes);
    return;
  }
  progress.removeAttribute("value");
}

function resetProgress() {
  downloadedBytes = 0;
  expectedBytes = 0;
  progress.max = 1;
  progress.value = 0;
  progressLabel.textContent = "";
}

function clearPreparedMedia() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = "";
  outputFileName = "";
  player.removeAttribute("src");
  player.classList.remove("ready");
  download.disabled = true;
}

function addExpectedBytes(response) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 0) {
    expectedBytes += contentLength;
    if (expectedBytes > MAX_OUTPUT_BYTES) {
      throw new Error("영상이 512MB 제한을 초과합니다.");
    }
  }
}

async function fetchResponse(url) {
  let response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      credentials: "include",
    });
  } catch {
    throw new Error(
      "영상 요청에 실패했습니다. 사이트 인증 또는 CORS 제한을 확인하세요.",
    );
  }

  if (!response.ok) {
    throw new Error(`영상 서버가 HTTP ${response.status} 오류를 반환했습니다.`);
  }
  return response;
}

async function readBytes(response, byteLimit = MAX_OUTPUT_BYTES) {
  addExpectedBytes(response);

  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    downloadedBytes += bytes.byteLength;
    if (downloadedBytes > byteLimit) {
      throw new Error("영상이 512MB 제한을 초과합니다.");
    }
    updateProgress();
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let responseBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    responseBytes += value.byteLength;
    downloadedBytes += value.byteLength;
    if (downloadedBytes > byteLimit) {
      await reader.cancel();
      throw new Error("영상이 512MB 제한을 초과합니다.");
    }
    updateProgress();
  }

  const result = new Uint8Array(responseBytes);
  let offset = 0;
  chunks.forEach((chunk) => {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return result;
}

async function fetchText(url) {
  const response = await fetchResponse(url);
  const contentLength = Number(response.headers.get("content-length"));
  if (contentLength > MAX_MANIFEST_BYTES) {
    throw new Error("재생목록이 비정상적으로 큽니다.");
  }
  const text = await response.text();
  if (new Blob([text]).size > MAX_MANIFEST_BYTES) {
    throw new Error("재생목록이 비정상적으로 큽니다.");
  }
  return text;
}

async function fetchMediaBytes(url) {
  const response = await fetchResponse(url);
  return readBytes(response);
}

function makeReady(blob, fileName) {
  if (!blob.size) throw new Error("완성된 영상 데이터가 비어 있습니다.");
  objectUrl = URL.createObjectURL(blob);
  outputFileName = fileName;
  player.src = objectUrl;
  player.classList.add("ready");
  emptyState.hidden = true;
  download.disabled = false;
  progress.max = 1;
  progress.value = 1;
  updateProgress(core.formatBytes(blob.size));
  setStatus(
    "재생·저장 준비가 끝났습니다.",
    "아래 영상 저장 버튼을 누르면 Safari 다운로드를 시작합니다.",
  );
  player.play().catch(() => {});
}

function startDownload() {
  if (!objectUrl || !outputFileName || !downloadFrame.contentWindow) {
    setStatus(
      "영상 저장을 시작하지 못했습니다.",
      "재생 파일 준비가 끝난 뒤 다시 시도하세요.",
    );
    return;
  }

  downloadRequestId = `download-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  download.disabled = true;
  setStatus(
    "Safari 다운로드를 시작하고 있습니다…",
    "다운로드 목록에 파일이 나타날 때까지 이 페이지를 닫지 마세요.",
  );
  downloadFrame.contentWindow.postMessage(
    {
      type: "VIDEO_REPLAY_DOWNLOAD",
      requestId: downloadRequestId,
      url: objectUrl,
      fileName: outputFileName,
    },
    "*",
  );

  clearTimeout(downloadAckTimer);
  downloadAckTimer = window.setTimeout(() => {
    download.disabled = false;
    setStatus(
      "영상 저장을 시작하지 못했습니다.",
      "영상 저장 버튼을 다시 눌러 주세요.",
    );
  }, 3000);
}

function receiveDownloadResult(event) {
  if (
    event.source !== downloadFrame.contentWindow ||
    event.data?.type !== "VIDEO_REPLAY_DOWNLOAD_RESULT" ||
    event.data?.requestId !== downloadRequestId
  ) {
    return;
  }

  clearTimeout(downloadAckTimer);
  download.disabled = false;
  if (!event.data.ok) {
    setStatus(
      "영상 저장을 시작하지 못했습니다.",
      event.data.error || "영상 저장 버튼을 다시 눌러 주세요.",
    );
    return;
  }
  setStatus(
    "Safari 다운로드를 시작했습니다.",
    "완료될 때까지 이 재생 페이지를 열어 두세요.",
  );
}

async function prepareDirect(item) {
  setStatus(
    "직접 영상 파일을 준비하고 있습니다…",
    "원본을 불러오는 동안 현재 페이지를 닫지 마세요.",
  );
  const response = await fetchResponse(item.url);
  const directFormats = {
    M4V: { extension: "m4v", contentType: "video/mp4" },
    MEDIA: { extension: "mp4", contentType: "video/mp4" },
    MOV: { extension: "mov", contentType: "video/quicktime" },
    MP4: { extension: "mp4", contentType: "video/mp4" },
    WEBM: { extension: "webm", contentType: "video/webm" },
  };
  const format = directFormats[item.format] ?? directFormats.MEDIA;
  const responseContentType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .toLowerCase();
  const contentType =
    responseContentType?.startsWith("video/") ||
    responseContentType === "application/mp4"
      ? responseContentType
      : item.contentType || format.contentType;
  const bytes = await readBytes(response);
  makeReady(
    new Blob([bytes], { type: contentType }),
    core.outputFileName(item.name, format.extension),
  );
}

async function resolveHlsMediaPlaylist(item) {
  const firstPlaylist = core.parseHlsPlaylist(
    await fetchText(item.url),
    item.url,
  );
  if (firstPlaylist.type === "media") return firstPlaylist;

  const variant = core.chooseHighestBandwidthVariant(firstPlaylist.variants);
  if (!variant) throw new Error("HLS 화질 항목을 찾지 못했습니다.");
  if (variant.audioGroup) {
    throw new Error(
      "영상과 음성이 분리된 HLS는 아직 하나의 파일로 합칠 수 없습니다.",
    );
  }

  setStatus(
    "가장 높은 화질의 HLS 재생목록을 확인하고 있습니다…",
    variant.resolution
      ? `${variant.resolution} 화질을 선택했습니다.`
      : "가장 높은 대역폭의 화질을 선택했습니다.",
  );
  return core.parseHlsPlaylist(await fetchText(variant.url), variant.url);
}

async function prepareHls(item) {
  setStatus(
    "HLS 재생목록을 확인하고 있습니다…",
    "비DRM VOD인지 확인한 뒤 모든 조각을 순서대로 받습니다.",
  );
  const playlist = await resolveHlsMediaPlaylist(item);
  core.validateHlsPlaylist(playlist);

  let initSegment = null;
  if (playlist.initSegmentUrl) {
    setStatus("HLS 초기화 조각을 받고 있습니다…");
    initSegment = await fetchMediaBytes(playlist.initSegmentUrl);
  }

  const segments = [];
  for (let index = 0; index < playlist.segments.length; index += 1) {
    setStatus(
      `영상 조각 ${index + 1}/${playlist.segments.length}을 받고 있습니다…`,
      "조각 순서를 보존하면서 하나의 재생 파일을 준비합니다.",
    );
    updateProgress(
      `${index}/${playlist.segments.length} · ${core.formatBytes(downloadedBytes)}`,
    );
    segments.push(await fetchMediaBytes(playlist.segments[index].url));
  }

  const container = core.detectSegmentContainer(
    segments[0],
    Boolean(initSegment),
  );
  let parts;
  if (container === "fmp4") {
    parts = initSegment ? [initSegment, ...segments] : segments;
  } else if (container === "mpegts") {
    parts = core.transmuxTransportStream(segments, globalThis.muxjs);
  } else {
    throw new Error("지원하는 MPEG-TS 또는 fMP4 조각이 아닙니다.");
  }

  setStatus("MP4 재생 파일을 마무리하고 있습니다…");
  makeReady(
    new Blob(parts, { type: "video/mp4" }),
    core.outputFileName(item.name, "mp4"),
  );
}

async function prepareCaptured(item, sessionId) {
  if (!captureTransfer) {
    throw new Error("캡처 전송 모듈을 불러오지 못했습니다.");
  }

  setStatus(
    "원본 페이지에서 캡처 영상을 준비하고 있습니다…",
    "원본 영상 탭을 닫지 마세요.",
  );
  const prepared = await api.runtime.sendMessage({
    cmd: "PREPARE_CAPTURE_TRANSFER",
    sessionId,
  });
  const metadata = captureTransfer.normalizedMetadata(prepared);
  expectedBytes = metadata.byteLength;
  updateProgress(`0 B / ${core.formatBytes(expectedBytes)}`);

  const chunks = [];
  let offset = 0;
  while (offset < metadata.byteLength) {
    const length = captureTransfer.nextChunkLength(
      metadata.byteLength - offset,
    );
    const percent = Math.floor((offset / metadata.byteLength) * 100);
    setStatus(
      `캡처 영상을 전송하고 있습니다… ${percent}%`,
      "Safari 페이지 전용 Blob을 확장 재생 페이지로 안전하게 옮기는 중입니다.",
    );

    const response = await api.runtime.sendMessage({
      cmd: "READ_CAPTURE_TRANSFER_CHUNK",
      sessionId,
      offset,
      length,
    });
    const bytes = captureTransfer.decodeChunk(
      response,
      offset,
      metadata.byteLength - offset,
    );
    chunks.push(bytes);
    offset += bytes.byteLength;
    downloadedBytes = offset;
    updateProgress(
      `${core.formatBytes(downloadedBytes)} / ${core.formatBytes(expectedBytes)}`,
    );

    if (response.done && offset < metadata.byteLength) {
      throw new Error("캡처 영상 전송이 예상보다 일찍 끝났습니다.");
    }
  }

  setStatus("캡처 영상을 재생 파일로 마무리하고 있습니다…");
  const blob = new Blob(chunks, { type: metadata.contentType });
  if (blob.size !== metadata.byteLength) {
    throw new Error("캡처 영상 전송 크기가 일치하지 않습니다.");
  }
  makeReady(blob, metadata.fileName);
}

async function getPlaybackItem() {
  const sessionId = new URLSearchParams(location.search).get("session");
  if (!sessionId) throw new Error("재생 세션 주소가 올바르지 않습니다.");
  const response = await api.runtime.sendMessage({
    cmd: "GET_PLAYBACK_SESSION",
    sessionId,
  });
  if (response?.error) throw new Error(response.error);
  if (!response?.item) throw new Error("재생할 영상 정보를 찾지 못했습니다.");
  return { item: response.item, sessionId };
}

async function run() {
  document.body.classList.remove("error");
  retry.hidden = true;
  clearPreparedMedia();
  resetProgress();

  try {
    const { item, sessionId } = await getPlaybackItem();
    titleElement.textContent = item.name || "감지된 영상";
    formatElement.textContent = item.format || "VIDEO";
    document.title = `${titleElement.textContent} · 재생·저장`;

    if (item.kind === "manifest" && item.format === "HLS") {
      await prepareHls(item);
      return;
    }
    if (item.kind === "direct") {
      await prepareDirect(item);
      return;
    }
    if (item.kind === "runtime") {
      await prepareCaptured(item, sessionId);
      return;
    }
    throw new Error("이 형식은 재생·저장 페이지에서 지원하지 않습니다.");
  } catch (error) {
    document.body.classList.add("error");
    emptyState.hidden = false;
    setStatus("영상을 준비하지 못했습니다.", error.message);
    progress.max = 1;
    progress.value = 0;
    progressLabel.textContent = "";
    retry.hidden = false;
  }
}

retry.addEventListener("click", run);
download.addEventListener("click", startDownload);
window.addEventListener("message", receiveDownloadResult);
window.addEventListener("beforeunload", () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
});

run();
