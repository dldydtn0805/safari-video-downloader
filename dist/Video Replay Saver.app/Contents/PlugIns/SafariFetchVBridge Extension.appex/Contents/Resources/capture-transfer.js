(function exposeCaptureTransfer(root, factory) {
  const api = factory();
  root.CaptureTransfer = api;
  if (typeof module !== "undefined") module.exports = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function captureTransfer() {
    const MAX_CAPTURE_BYTES = 512 * 1024 * 1024;
    const CHUNK_BYTES = 512 * 1024;

    function normalizedMetadata(response) {
      if (!response?.ok) {
        throw new Error(response?.error || "캡처 영상을 준비하지 못했습니다.");
      }

      const byteLength = Number(response.byteLength);
      if (!Number.isSafeInteger(byteLength) || byteLength <= 0) {
        throw new Error("캡처 영상 데이터가 비어 있습니다.");
      }
      if (byteLength > MAX_CAPTURE_BYTES) {
        throw new Error("캡처 영상이 512MB 제한을 초과했습니다.");
      }

      const rawContentType = String(response.contentType || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
      const contentType =
        rawContentType === "application/mp4" ? "video/mp4" : rawContentType;
      if (!["video/mp4", "video/webm"].includes(contentType)) {
        throw new Error(
          `지원하지 않는 캡처 영상 형식입니다: ${contentType || "unknown"}`,
        );
      }

      const defaultFileName =
        contentType === "video/webm"
          ? "captured-video.webm"
          : "captured-video.mp4";
      const requestedFileName = String(response.fileName || defaultFileName);
      const fileName =
        requestedFileName.replaceAll("\\", "_").replaceAll("/", "_") ||
        defaultFileName;

      return { byteLength, contentType, fileName };
    }

    function nextChunkLength(remainingBytes) {
      const remaining = Number(remainingBytes);
      if (!Number.isSafeInteger(remaining) || remaining <= 0) return 0;
      return Math.min(CHUNK_BYTES, remaining);
    }

    function decodeChunk(response, expectedOffset, remainingBytes) {
      if (!response?.ok) {
        throw new Error(response?.error || "캡처 영상 조각을 받지 못했습니다.");
      }

      const offset = Number(response.offset);
      const byteLength = Number(response.byteLength);
      if (offset !== expectedOffset) {
        throw new Error("캡처 영상 조각의 순서가 올바르지 않습니다.");
      }
      if (
        !Number.isSafeInteger(byteLength) ||
        byteLength <= 0 ||
        byteLength > nextChunkLength(remainingBytes)
      ) {
        throw new Error("캡처 영상 조각의 크기가 올바르지 않습니다.");
      }
      if (typeof response.data !== "string") {
        throw new Error("캡처 영상 조각 데이터가 올바르지 않습니다.");
      }

      let binary;
      try {
        binary = globalThis.atob(response.data);
      } catch {
        throw new Error("캡처 영상 조각을 해석하지 못했습니다.");
      }
      if (binary.length !== byteLength) {
        throw new Error("캡처 영상 조각이 전송 중 손상되었습니다.");
      }

      const bytes = new Uint8Array(byteLength);
      for (let index = 0; index < byteLength; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return bytes;
    }

    return {
      CHUNK_BYTES,
      MAX_CAPTURE_BYTES,
      decodeChunk,
      nextChunkLength,
      normalizedMetadata,
    };
  },
);
