(function exposeCaptureSpeed(root, factory) {
  const api = factory();
  root.CaptureSpeed = api;
  if (typeof module !== "undefined") module.exports = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function captureSpeed() {
    const maximumPlaybackRate = 16;

    function captureSpeedAction(item) {
      if (
        item.kind !== "runtime" ||
        item.format !== "MSE" ||
        !item.replayable ||
        !item.captureId ||
        item.captureComplete ||
        item.captureTruncated ||
        item.captureEncrypted
      ) {
        return null;
      }
      return item.captureSpeedActive
        ? { label: "1배속 복원", playbackRate: 1 }
        : { label: "16배속 캡처", playbackRate: maximumPlaybackRate };
    }

    function createCaptureSpeedController({
      documentRef,
      isVideoElement,
      onChange = () => {},
    }) {
      let activeCapture = null;

      function videosIn(root = documentRef) {
        const videos = [];
        if (isVideoElement(root)) videos.push(root);
        root?.querySelectorAll?.("video").forEach((video) => {
          if (isVideoElement(video) && !videos.includes(video)) {
            videos.push(video);
          }
        });
        return videos;
      }

      function remember(video) {
        if (!activeCapture.originalRates.has(video)) {
          activeCapture.originalRates.set(video, {
            defaultPlaybackRate: video.defaultPlaybackRate,
            playbackRate: video.playbackRate,
          });
        }
      }

      function enforce(video, requestPlayback = false) {
        if (!activeCapture || !isVideoElement(video)) return;
        remember(video);
        try {
          if (video.defaultPlaybackRate !== activeCapture.playbackRate) {
            video.defaultPlaybackRate = activeCapture.playbackRate;
          }
          if (video.playbackRate !== activeCapture.playbackRate) {
            video.playbackRate = activeCapture.playbackRate;
          }
          if (requestPlayback && video.paused) {
            video.play?.()?.catch?.(() => {});
          }
        } catch {
          // One unsupported video must not stop the other videos in this frame.
        }
      }

      function reinforce(root = documentRef) {
        if (!activeCapture) return 0;
        const videos = videosIn(root);
        videos.forEach((video) => enforce(video));
        return videos.length;
      }

      function stop(captureId = "", notify = true) {
        if (
          !activeCapture ||
          (captureId && activeCapture.captureId !== captureId)
        ) {
          return { ok: true, active: false, restoredVideos: 0 };
        }

        const completedCaptureId = activeCapture.captureId;
        let restoredVideos = 0;
        activeCapture.originalRates.forEach((original, video) => {
          try {
            video.defaultPlaybackRate = original.defaultPlaybackRate;
            video.playbackRate = original.playbackRate;
            restoredVideos += 1;
          } catch {
            // Removed or page-owned elements may reject property updates.
          }
        });
        activeCapture = null;
        if (notify) {
          onChange({
            active: false,
            captureId: completedCaptureId,
            playbackRate: 1,
          });
        }
        return { ok: true, active: false, restoredVideos };
      }

      function start(captureId, requestedRate = maximumPlaybackRate) {
        if (!captureId) {
          return { ok: false, error: "캡처 세션을 찾지 못했습니다." };
        }
        const playbackRate = Math.min(
          maximumPlaybackRate,
          Math.max(1, Number(requestedRate) || 1),
        );
        if (playbackRate === 1) return stop(captureId);

        stop("", false);
        activeCapture = {
          captureId,
          originalRates: new Map(),
          playbackRate,
        };
        const videos = videosIn(documentRef);
        if (!videos.length) {
          activeCapture = null;
          return {
            ok: false,
            error: "이 프레임에서 재생 중인 영상을 찾지 못했습니다.",
          };
        }

        const pausedVideos = videos.filter((video) => video.paused).length;
        videos.forEach((video) => enforce(video, true));
        const appliedVideos = videos.filter(
          (video) => video.playbackRate === playbackRate,
        ).length;
        if (!appliedVideos) {
          activeCapture = null;
          return {
            ok: false,
            error: `${playbackRate}배속을 적용할 수 없는 영상입니다.`,
          };
        }

        onChange({
          active: true,
          captureId,
          playbackRate,
        });
        return {
          ok: true,
          active: true,
          appliedVideos,
          pausedVideos,
          playbackRate,
        };
      }

      function finish(captureId) {
        return stop(captureId);
      }

      function handleRateChange(event) {
        if (!activeCapture || !isVideoElement(event.target)) return;
        enforce(event.target);
      }

      function handlePlay(event) {
        if (!activeCapture || !isVideoElement(event.target)) return;
        enforce(event.target);
      }

      documentRef.addEventListener?.("ratechange", handleRateChange, true);
      documentRef.addEventListener?.("play", handlePlay, true);

      return {
        finish,
        reinforce,
        start,
        stop,
      };
    }

    return {
      captureSpeedAction,
      createCaptureSpeedController,
      maximumPlaybackRate,
    };
  },
);
