function normalizeTrackTimelines(parsedTracks) {
  if (!parsedTracks.length) return [];

  const timelineStartSeconds = Math.min(
    ...parsedTracks.map((parsedTrack) => {
      const timescale = Number(parsedTrack.track?.timescale);
      const firstDts = Math.min(
        ...parsedTrack.samples.map((sample) => Number(sample.dts)),
      );
      if (
        !Number.isFinite(timescale) ||
        timescale <= 0 ||
        !Number.isFinite(firstDts)
      ) {
        throw new Error("MP4 샘플 타임라인이 올바르지 않습니다.");
      }
      return firstDts / timescale;
    }),
  );

  return parsedTracks.map((parsedTrack) => {
    const timescale = parsedTrack.track.timescale;
    const timestampOffset = Math.round(timelineStartSeconds * timescale);
    return {
      ...parsedTrack,
      samples: parsedTrack.samples.map((sample) => {
        const dts = Math.max(0, sample.dts - timestampOffset);
        return {
          ...sample,
          cts: dts + (sample.cts - sample.dts),
          dts,
        };
      }),
    };
  });
}

function createMseMuxer(mp4box) {
  if (!mp4box?.createFile) {
    throw new Error("MP4 병합 모듈을 불러오지 못했습니다.");
  }

  function contentTypeBase(contentType) {
    return String(contentType || "")
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
  }

  function copyChunkBuffer(chunk) {
    if (chunk instanceof ArrayBuffer) return chunk.slice(0);
    if (!ArrayBuffer.isView(chunk)) {
      throw new Error("MP4 조각 데이터가 올바르지 않습니다.");
    }
    return chunk.buffer.slice(
      chunk.byteOffset,
      chunk.byteOffset + chunk.byteLength,
    );
  }

  function trackKind(track) {
    if (track.type === "video" || track.video) return "video";
    if (track.type === "audio" || track.audio) return "audio";
    return "";
  }

  function parseSource(source, sourceIndex) {
    if (
      !["video/mp4", "audio/mp4", "application/mp4"].includes(
        contentTypeBase(source.contentType),
      )
    ) {
      throw new Error("분리형 MSE는 MP4 영상·음성 조각만 병합할 수 있습니다.");
    }
    if (!source.chunks?.length) {
      throw new Error("영상 또는 음성 조각이 비어 있습니다.");
    }

    const file = mp4box.createFile();
    const extractedSamples = new Map();
    let info;
    let parseError = "";

    file.onError = (module, message) => {
      parseError = [module, message].filter(Boolean).join(": ");
    };
    file.onReady = (readyInfo) => {
      info = readyInfo;
      readyInfo.tracks.forEach((track) => {
        if (!trackKind(track)) return;
        extractedSamples.set(track.id, []);
        file.setExtractionOptions(
          track.id,
          { sourceIndex, trackId: track.id },
          { nbSamples: 1000 },
        );
      });
      file.start();
    };
    file.onSamples = (trackId, _user, samples) => {
      const collected = extractedSamples.get(trackId);
      if (collected) collected.push(...samples);
    };

    let fileStart = 0;
    source.chunks.forEach((chunk) => {
      const buffer = copyChunkBuffer(chunk);
      buffer.fileStart = fileStart;
      fileStart += buffer.byteLength;
      file.appendBuffer(buffer);
    });
    file.flush();

    if (parseError) {
      throw new Error(`MP4 조각을 해석하지 못했습니다: ${parseError}`);
    }
    if (!info?.tracks?.length) {
      throw new Error("MP4 조각에서 영상·음성 트랙을 찾지 못했습니다.");
    }

    return info.tracks
      .map((track) => {
        const kind = trackKind(track);
        if (!kind) return null;
        const samples = extractedSamples.get(track.id) || [];
        if (!samples.length || samples.some((sample) => !sample.data)) {
          throw new Error(
            `${kind === "video" ? "영상" : "음성"} 샘플을 추출하지 못했습니다.`,
          );
        }
        const trak = file.getTrackById(track.id);
        const sampleEntry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
        if (!sampleEntry?.type) {
          throw new Error("MP4 코덱 정보를 읽지 못했습니다.");
        }
        return {
          info,
          kind,
          sampleEntry,
          samples,
          track,
        };
      })
      .filter(Boolean);
  }

  function sampleEnd(track) {
    return track.samples.reduce(
      (maximum, sample) =>
        Math.max(maximum, sample.dts + Math.max(0, sample.duration)),
      0,
    );
  }

  function trackOptions(parsedTrack, movieTimescale) {
    const { kind, sampleEntry, samples, track } = parsedTrack;
    const mediaDuration = sampleEnd(parsedTrack);
    const duration = Math.ceil(
      (mediaDuration / track.timescale) * movieTimescale,
    );
    const options = {
      description_boxes: [...(sampleEntry.boxes || [])],
      duration,
      height: track.video?.height || track.track_height || 0,
      hdlr: kind === "video" ? "vide" : "soun",
      language: track.language || "und",
      layer: track.layer || 0,
      media_duration: mediaDuration,
      name: kind === "video" ? "Captured video" : "Captured audio",
      timescale: track.timescale,
      type: sampleEntry.type,
      width: track.video?.width || track.track_width || 0,
    };

    if (kind === "audio") {
      options.channel_count =
        sampleEntry.channel_count || track.audio?.channel_count || 2;
      options.samplesize =
        sampleEntry.samplesize || track.audio?.sample_size || 16;
      options.samplerate =
        sampleEntry.samplerate || track.audio?.sample_rate || track.timescale;
    }
    if (samples[0]?.description_index > 0) {
      options.default_sample_description_index =
        samples[0].description_index + 1;
    }
    return options;
  }

  function muxMp4Buffers(sources, requireAudio) {
    if (!Array.isArray(sources) || !sources.length) {
      throw new Error("캡처된 SourceBuffer가 없습니다.");
    }
    const populatedSources = sources.filter((source) =>
      source.chunks?.some((chunk) => chunk?.byteLength > 0),
    );
    if (!populatedSources.length) {
      throw new Error("캡처된 영상·음성 조각이 없습니다.");
    }

    const parsedTracks = populatedSources.flatMap(parseSource);
    const videoTracks = parsedTracks.filter((track) => track.kind === "video");
    const audioTracks = parsedTracks.filter((track) => track.kind === "audio");
    if (!videoTracks.length) {
      throw new Error(
        "영상 조각이 캡처되지 않았습니다. 원본 페이지를 새로고침한 뒤 다시 재생하세요.",
      );
    }
    if (requireAudio && !audioTracks.length) {
      throw new Error(
        "음성 조각이 캡처되지 않았습니다. 원본 페이지를 새로고침한 뒤 다시 재생하세요.",
      );
    }
    if (videoTracks.length !== 1 || audioTracks.length > 1) {
      throw new Error(
        "영상 트랙 1개와 최대 음성 트랙 1개인 MSE만 병합할 수 있습니다.",
      );
    }

    const selectedTracks = normalizeTrackTimelines([
      videoTracks[0],
      ...audioTracks,
    ]);
    const movieTimescale = 1000;
    const durationSeconds = Math.max(
      ...selectedTracks.map(
        (track) => sampleEnd(track) / track.track.timescale,
      ),
    );
    const brands = [
      ...new Set(
        selectedTracks
          .flatMap((track) => track.info.brands || [])
          .filter((brand) => typeof brand === "string" && brand.length === 4),
      ),
    ];
    const output = mp4box.createFile();
    output.init({
      brands: brands.length ? brands : ["iso4"],
      duration: Math.ceil(durationSeconds * movieTimescale),
      timescale: movieTimescale,
    });

    const outputTrackIds = new Map();
    selectedTracks.forEach((track) => {
      const outputTrackId = output.addTrack(
        trackOptions(track, movieTimescale),
      );
      if (!outputTrackId) {
        throw new Error(`${track.kind} 트랙을 MP4에 추가하지 못했습니다.`);
      }
      outputTrackIds.set(track, outputTrackId);
    });

    const interleavedSamples = selectedTracks
      .flatMap((track) =>
        track.samples.map((sample) => ({
          sample,
          time: sample.dts / track.track.timescale,
          track,
        })),
      )
      .sort((left, right) => left.time - right.time);

    interleavedSamples.forEach(({ sample, track }) => {
      output.addSample(outputTrackIds.get(track), sample.data, {
        cts: sample.cts,
        degradation_priority: sample.degradation_priority,
        depends_on: sample.depends_on,
        dts: sample.dts,
        duration: sample.duration,
        has_redundancy: sample.has_redundancy,
        is_depended_on: sample.is_depended_on,
        is_leading: sample.is_leading,
        is_sync: sample.is_sync,
        sample_description_index: 1,
        subsamples: sample.subsamples,
      });
    });

    const stream = output.getBuffer();
    const bytes = new Uint8Array(stream.buffer);
    if (!bytes.byteLength) {
      throw new Error("병합된 MP4 파일이 비어 있습니다.");
    }
    return bytes;
  }

  function muxSeparatedMp4Buffers(sources) {
    return muxMp4Buffers(sources, true);
  }

  function normalizeSingleMp4Buffer(source) {
    return muxMp4Buffers([source], false);
  }

  return { muxSeparatedMp4Buffers, normalizeSingleMp4Buffer };
}

if (globalThis.VideoReplayMP4Box) {
  globalThis.VideoReplayMseMuxer = createMseMuxer(globalThis.VideoReplayMP4Box);
}

if (typeof module !== "undefined") {
  module.exports = { createMseMuxer, normalizeTrackTimelines };
}
