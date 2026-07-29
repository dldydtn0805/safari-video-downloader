(function exposePlayerCore(root, factory) {
  const api = factory();
  root.VideoReplayCore = api;
  if (typeof module !== "undefined") module.exports = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function playerCore() {
    function parseAttributeList(value = "") {
      const attributes = {};
      let index = 0;

      while (index < value.length) {
        while (value[index] === "," || /\s/.test(value[index] ?? ""))
          index += 1;
        const keyStart = index;
        while (index < value.length && value[index] !== "=") index += 1;
        if (index >= value.length) break;

        const key = value.slice(keyStart, index).trim();
        index += 1;
        let parsedValue;

        if (value[index] === '"') {
          index += 1;
          const valueStart = index;
          while (index < value.length && value[index] !== '"') index += 1;
          parsedValue = value.slice(valueStart, index);
          index += 1;
        } else {
          const valueStart = index;
          while (index < value.length && value[index] !== ",") index += 1;
          parsedValue = value.slice(valueStart, index).trim();
        }

        if (key) attributes[key] = parsedValue;
        while (index < value.length && value[index] !== ",") index += 1;
        if (value[index] === ",") index += 1;
      }

      return attributes;
    }

    function resolveUrl(value, baseUrl) {
      try {
        return new URL(value, baseUrl).href;
      } catch {
        throw new Error(`재생목록에 잘못된 주소가 있습니다: ${value}`);
      }
    }

    function nextUri(lines, startIndex) {
      for (let index = startIndex; index < lines.length; index += 1) {
        const line = lines[index];
        if (line && !line.startsWith("#")) return line;
      }
      return "";
    }

    function parseHlsPlaylist(text, playlistUrl) {
      const lines = String(text)
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map((line) => line.trim());

      if (lines[0] !== "#EXTM3U") {
        throw new Error("올바른 HLS 재생목록이 아닙니다.");
      }

      const variants = [];
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
        const attributes = parseAttributeList(
          line.slice(line.indexOf(":") + 1),
        );
        const uri = nextUri(lines, index + 1);
        if (!uri) continue;
        variants.push({
          url: resolveUrl(uri, playlistUrl),
          bandwidth: Number(attributes.BANDWIDTH) || 0,
          resolution: attributes.RESOLUTION || "",
          audioGroup: attributes.AUDIO || "",
        });
      }

      if (variants.length) {
        return { type: "master", variants };
      }

      const segments = [];
      const encryptionMethods = new Set();
      let initSegmentUrl = "";
      let hasByteRange = false;
      let hasDiscontinuity = false;

      lines.forEach((line) => {
        if (line.startsWith("#EXT-X-MAP:")) {
          const attributes = parseAttributeList(
            line.slice(line.indexOf(":") + 1),
          );
          if (attributes.URI) {
            initSegmentUrl = resolveUrl(attributes.URI, playlistUrl);
          }
          if (attributes.BYTERANGE) hasByteRange = true;
          return;
        }
        if (line.startsWith("#EXT-X-KEY:")) {
          const attributes = parseAttributeList(
            line.slice(line.indexOf(":") + 1),
          );
          if (attributes.METHOD && attributes.METHOD !== "NONE") {
            encryptionMethods.add(attributes.METHOD);
          }
          return;
        }
        if (line.startsWith("#EXT-X-BYTERANGE:")) {
          hasByteRange = true;
          return;
        }
        if (line === "#EXT-X-DISCONTINUITY") {
          hasDiscontinuity = true;
          return;
        }
        if (line && !line.startsWith("#")) {
          segments.push({ url: resolveUrl(line, playlistUrl) });
        }
      });

      return {
        type: "media",
        segments,
        initSegmentUrl,
        hasEndList: lines.includes("#EXT-X-ENDLIST"),
        hasByteRange,
        hasDiscontinuity,
        encryptionMethods: [...encryptionMethods],
      };
    }

    function chooseHighestBandwidthVariant(variants = []) {
      return [...variants].sort(
        (left, right) => right.bandwidth - left.bandwidth,
      )[0];
    }

    function validateHlsPlaylist(playlist) {
      if (!playlist.hasEndList) {
        throw new Error("라이브 HLS는 완성된 파일로 저장할 수 없습니다.");
      }
      if (playlist.encryptionMethods.length) {
        throw new Error(
          `암호화된 HLS(${playlist.encryptionMethods.join(", ")})는 처리하지 않습니다.`,
        );
      }
      if (playlist.hasByteRange) {
        throw new Error("Byte Range HLS는 이번 버전에서 지원하지 않습니다.");
      }
      if (playlist.hasDiscontinuity) {
        throw new Error(
          "중간에 타임라인이 바뀌는 HLS는 안전하게 조합할 수 없습니다.",
        );
      }
      if (!playlist.segments.length) {
        throw new Error("HLS 재생목록에 영상 조각이 없습니다.");
      }
      if (playlist.segments.length > 20_000) {
        throw new Error("영상 조각이 너무 많아 안전하게 처리할 수 없습니다.");
      }
    }

    function hasMp4Box(bytes, type) {
      if (!bytes || bytes.byteLength < 8) return false;
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      return String.fromCharCode(view[4], view[5], view[6], view[7]) === type;
    }

    function detectSegmentContainer(bytes, hasInitSegment = false) {
      if (hasInitSegment) return "fmp4";
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (
        hasMp4Box(view, "ftyp") ||
        hasMp4Box(view, "styp") ||
        hasMp4Box(view, "moof") ||
        hasMp4Box(view, "moov")
      ) {
        return "fmp4";
      }
      if (
        view[0] === 0x47 &&
        (view.byteLength < 376 || (view[188] === 0x47 && view[376] === 0x47))
      ) {
        return "mpegts";
      }
      return "unknown";
    }

    function outputFileName(name = "video", extension = "mp4") {
      const decodedName = String(name)
        .replace(/[\\/:*?"<>|]+/g, "-")
        .trim();
      const withoutExtension = decodedName.replace(
        /\.(?:m3u8?|mpd|m4v|mov|webm|ogv|mkv|avi|mp4)$/i,
        "",
      );
      return `${withoutExtension || "video"}.${extension}`;
    }

    function transmuxTransportStream(segments, muxjs) {
      const Transmuxer = muxjs?.mp4?.Transmuxer ?? muxjs?.Transmuxer;
      if (!Transmuxer) {
        throw new Error("MPEG-TS 변환기를 불러오지 못했습니다.");
      }

      const transmuxer = new Transmuxer({ remux: true });
      const mediaParts = [];
      let initSegment = null;
      transmuxer.on("data", (segment) => {
        if (!initSegment && segment.initSegment?.byteLength) {
          initSegment = new Uint8Array(segment.initSegment);
        }
        if (segment.data?.byteLength) {
          mediaParts.push(new Uint8Array(segment.data));
        }
      });

      segments.forEach((segment) => {
        transmuxer.push(segment);
        transmuxer.flush();
      });
      transmuxer.dispose?.();

      if (!initSegment || !mediaParts.length) {
        throw new Error("MPEG-TS 조각을 MP4로 변환하지 못했습니다.");
      }
      return [initSegment, ...mediaParts];
    }

    function formatBytes(value) {
      if (!Number.isFinite(value) || value < 0) return "알 수 없는 크기";
      if (value < 1024) return `${value} B`;
      const units = ["KB", "MB", "GB"];
      let size = value;
      let unit = "B";
      for (const candidate of units) {
        size /= 1024;
        unit = candidate;
        if (size < 1024) break;
      }
      return `${size.toFixed(size >= 100 ? 0 : 1)} ${unit}`;
    }

    return {
      chooseHighestBandwidthVariant,
      detectSegmentContainer,
      formatBytes,
      outputFileName,
      parseAttributeList,
      parseHlsPlaylist,
      transmuxTransportStream,
      validateHlsPlaylist,
    };
  },
);
