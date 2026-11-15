const initialCenter = [39.5, -8.0];
const map = L.map("map", {
  zoomControl: false,
  preferCanvas: true,
}).setView(initialCenter, 6);

L.control.zoom({ position: "bottomleft" }).addTo(map);
const baseLayer = L.tileLayer("https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", {
  maxZoom: 19,
  subdomains: ["mt0", "mt1", "mt2", "mt3"],
  attribution: "&copy; Google",
}).addTo(map);
let mapTilesLoaded = false;
baseLayer.on("load", () => {
  mapTilesLoaded = true;
});
baseLayer.on("loading", () => {
  mapTilesLoaded = false;
});

const elements = {
  activeDate: document.querySelector("#activeDate"),
  activeImage: document.querySelector("#activeImage"),
  activeLocation: document.querySelector("#activeLocation"),
  activeName: document.querySelector("#activeName"),
  activePhoto: document.querySelector("#activePhoto"),
  activeVideo: document.querySelector("#activeVideo"),
  audioButton: document.querySelector("#audioButton"),
  audioIcon: document.querySelector("#audioIcon"),
  cinemaDate: document.querySelector("#cinemaDate"),
  cinemaImage: document.querySelector("#cinemaImage"),
  cinemaName: document.querySelector("#cinemaName"),
  cinemaPhoto: document.querySelector("#cinemaPhoto"),
  cinemaVideo: document.querySelector("#cinemaVideo"),
  currentTime: document.querySelector("#currentTime"),
  dropZone: document.querySelector("#dropZone"),
  eventLog: document.querySelector("#eventLog"),
  mapLoader: document.querySelector("#mapLoader"),
  mapPlayButton: document.querySelector("#mapPlayButton"),
  photoCount: document.querySelector("#photoCount"),
  photoInput: document.querySelector("#photoInput"),
  photoList: document.querySelector("#photoList"),
  playButton: document.querySelector("#playButton"),
  playIcon: document.querySelector("#playIcon"),
  resetButton: document.querySelector("#resetButton"),
  routeDistance: document.querySelector("#routeDistance"),
  routeSpan: document.querySelector("#routeSpan"),
  shareLinkButton: document.querySelector("#shareLinkButton"),
  shareLinkButtonLabel: document.querySelector("#shareLinkButtonLabel"),
  speedRange: document.querySelector("#speedRange"),
  statusBox: document.querySelector("#statusBox"),
  timelineRange: document.querySelector("#timelineRange"),
  totalTime: document.querySelector("#totalTime"),
  template: document.querySelector("#photoListItemTemplate"),
};

let photos = [];
let markers = [];
let routeLine = null;
let progressLine = null;
let activeMarker = null;
let activeIndex = 0;
let rejectedPhotos = [];
let isPlaying = false;
let animationFrame = null;
let lastFrameAt = 0;
let playbackPosition = 0;
let playbackPhase = "media";
let phaseElapsed = 0;
let audioEnabled = true;
let isMapOnlyMode = false;
const travelDurationSeconds = 1.5;

const formatDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const exifReader = globalThis.exifr;
updateAudioButton();
logEvent("App ready", "Waiting for media upload or shared route.");

elements.photoInput.addEventListener("change", (event) => {
  handleFiles([...event.target.files]);
});

elements.dropZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  elements.dropZone.classList.add("is-dragging");
});

elements.dropZone.addEventListener("dragleave", () => {
  elements.dropZone.classList.remove("is-dragging");
});

elements.dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  elements.dropZone.classList.remove("is-dragging");
  handleFiles([...event.dataTransfer.files].filter(isSupportedMediaFile));
});

elements.playButton.addEventListener("click", () => {
  if (photos.length < 2) return;
  isPlaying ? pauseAnimation() : playAnimation();
});

elements.audioButton.addEventListener("click", () => {
  setAudioEnabled(!audioEnabled);
});

elements.mapPlayButton.addEventListener("click", () => {
  setAudioEnabled(true);
  elements.mapPlayButton.hidden = true;
  document.body.classList.add("has-started-shared-playback");
  logEvent("Shared playback started", "User clicked play.");
  playAnimation();
});

elements.resetButton.addEventListener("click", () => {
  pauseAnimation();
  setPlaybackPosition(0);
});

elements.timelineRange.addEventListener("input", (event) => {
  pauseAnimation();
  setPlaybackPosition(Number(event.target.value));
});

elements.shareLinkButton.addEventListener("click", () => {
  copyMapOnlyLink();
});

loadSharedRoute();

async function handleFiles(files) {
  if (!files.length) return;
  logEvent("Upload started", `${files.length} files selected.`);
  if (!exifReader?.parse) {
    setStatus("Metadata unavailable", "The EXIF parser did not load. Check the network connection.");
    logEvent("Metadata parser missing", "exifr did not load.");
    return;
  }

  pauseAnimation();
  setStatus("Reading photos", "Extracting dates and coordinates from image metadata.");

  const parsed = await Promise.all(files.map(readPhoto));
  const validPhotos = parsed
    .filter((result) => result.photo)
    .map((result) => result.photo)
    .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
  rejectedPhotos = parsed.filter((result) => !result.photo);
  await addAddresses(validPhotos);

  const skipped = files.length - validPhotos.length;
  photos = validPhotos;
  activeIndex = 0;
  playbackPosition = 0;
  playbackPhase = "media";
  phaseElapsed = 0;
  elements.shareLinkButton.disabled = photos.length < 2;

  renderRoute();

  if (!photos.length) {
    setStatus("No mapped photos", summarizeRejectedPhotos(rejectedPhotos));
    logEvent("No mapped media", summarizeRejectedPhotos(rejectedPhotos));
    renderRejectedList();
    return;
  }

  const swappedCount = photos.filter((photo) => photo.swappedCoordinates).length;
  const swappedSuffix = swappedCount ? ` ${swappedCount} coordinate pairs were auto-corrected.` : "";
  const suffix = skipped ? ` ${skipped} skipped: ${summarizeRejectedPhotos(rejectedPhotos)}` : "";
  setStatus("Route ready", `${photos.length} photos mapped.${swappedSuffix}${suffix}`);
  logEvent("Route ready", `${photos.length} mapped, ${skipped} skipped.`);
}

async function readPhoto(file) {
  try {
    logEvent("Reading metadata", file.name);
    const metadata = await readMetadata(file);
    const videoMetadata = isVideoFile(file) ? await readVideoMetadata(file) : {};
    const gpsMetadata =
      (!hasCoordinate(metadata?.latitude) || !hasCoordinate(metadata?.longitude)) && exifReader.gps
        ? await exifReader.gps(file).catch(() => null)
        : null;
    const rawLat = readCoordinate(
      metadata?.latitude ?? gpsMetadata?.latitude ?? metadata?.GPSLatitude ?? videoMetadata.latitude,
      metadata?.GPSLatitudeRef,
    );
    const rawLng = readCoordinate(
      metadata?.longitude ?? gpsMetadata?.longitude ?? metadata?.GPSLongitude ?? videoMetadata.longitude,
      metadata?.GPSLongitudeRef,
    );
    const { lat, lng, swapped } = normalizeCoordinates(rawLat, rawLng);
    const capturedAt = readCaptureDate(
      metadata?.DateTimeOriginal ??
        metadata?.CreateDate ??
        metadata?.ModifyDate ??
        metadata?.MediaCreateDate ??
        metadata?.TrackCreateDate ??
        videoMetadata.capturedAt,
      file,
    );

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      logEvent("Skipped missing GPS", file.name);
      return { file, reason: "missing GPS" };
    }

    if (!capturedAt) {
      logEvent("Skipped missing date", file.name);
      return { file, reason: "missing date" };
    }

    const mediaType = isVideoFile(file) ? "video" : "image";
    const objectUrl = await createPreviewUrl(file);

    return {
      photo: {
        capturedAt,
        address: formatFallbackAddress(lat, lng),
        durationSeconds: mediaType === "video" ? await readVideoDuration(objectUrl) : 4,
        file,
        id: crypto.randomUUID(),
        lat,
        lng,
        mediaType,
        name: file.name,
        objectUrl,
        swappedCoordinates: swapped,
      },
    };
  } catch (error) {
    console.warn(`Could not read metadata for ${file.name}`, error);
    logEvent("Metadata read failed", file.name);
    const extension = file.name.split(".").pop()?.toLowerCase();
    const reason = ["heic", "heif"].includes(extension)
      ? "unreadable HEIC metadata"
      : ["mov", "mp4", "m4v"].includes(extension)
        ? "unreadable video metadata"
        : "unreadable metadata";
    return { file, reason };
  }
}

async function readMetadata(file) {
  const attempts = [
    () => exifReader.parse(file, { gps: true, tiff: true, ifd0: true, exif: true }),
    () => exifReader.parse(file),
  ];

  for (const attempt of attempts) {
    const metadata = await attempt().catch((error) => {
      console.warn(`Metadata parse attempt failed for ${file.name}`, error);
      return null;
    });
    if (metadata) return metadata;
  }

  return {};
}

async function readVideoMetadata(file) {
  const text = await readFileTextSample(file);
  const location = findIso6709Location(text);
  const capturedAt = findQuickTimeDate(text);

  return {
    capturedAt,
    latitude: location?.lat,
    longitude: location?.lng,
  };
}

async function readFileTextSample(file) {
  const chunkSize = 2_000_000;
  const chunks = [file.slice(0, chunkSize)];
  if (file.size > chunkSize) {
    chunks.push(file.slice(Math.max(0, file.size - chunkSize)));
  }

  const buffers = await Promise.all(chunks.map((chunk) => chunk.arrayBuffer()));
  return buffers.map((buffer) => new TextDecoder("latin1").decode(buffer)).join("\n");
}

function findIso6709Location(text) {
  const match = text.match(/([+-]\d{2,3}\.\d{3,})([+-]\d{2,3}\.\d{3,})(?:[+-]\d{1,4}\.\d+)?\//);
  if (!match) return null;

  return {
    lat: Number(match[1]),
    lng: Number(match[2]),
  };
}

function findQuickTimeDate(text) {
  const match = text.match(/\b(20\d{2}[-:]\d{2}[-:]\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})?)\b/);
  if (!match) return null;

  const normalized = match[1].replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3");
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function renderRoute() {
  clearMapLayers();
  if (!isMapOnlyMode) {
    renderPhotoList();
  }
  updateStats();

  elements.timelineRange.max = Math.max(photos.length, 0);
  elements.timelineRange.value = "0";

  if (!photos.length) {
    if (elements.activePhoto) elements.activePhoto.hidden = true;
    if (elements.currentTime) elements.currentTime.textContent = "--";
    if (elements.totalTime) elements.totalTime.textContent = "--";
    map.setView(initialCenter, 6);
    return;
  }

  logEvent("Rendering route", `${photos.length} points.`);
  const points = photos.map((photo) => [photo.lat, photo.lng]);
  routeLine = L.polyline(points, {
    color: "#6b7280",
    dashArray: "6 10",
    opacity: 0.65,
    weight: 3,
  }).addTo(map);
  progressLine = L.polyline([points[0]], {
    color: "#0f766e",
    opacity: 0.95,
    weight: 5,
  }).addTo(map);

  markers = photos.map((photo, index) =>
    L.marker([photo.lat, photo.lng], {
      icon: makePhotoIcon(index + 1),
      title: photo.address,
    })
      .addTo(map)
      .on("click", () => {
        pauseAnimation();
        setPlaybackPosition(index);
      }),
  );

  activeMarker = L.marker(points[0], {
    icon: L.divIcon({
      className: "",
      html: '<div class="pulse-marker"></div>',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    }),
    zIndexOffset: 1000,
  }).addTo(map);

  map.fitBounds(routeLine.getBounds().pad(0.2), { animate: false });
  setPlaybackPosition(0);
}

function renderPhotoList() {
  elements.photoList.replaceChildren();

  photos.forEach((photo, index) => {
    const item = elements.template.content.firstElementChild.cloneNode(true);
    const button = item.querySelector("button");
    const image = item.querySelector("img");
    const title = item.querySelector("strong");
    const date = item.querySelector("small");

    button.addEventListener("click", () => {
      pauseAnimation();
      setPlaybackPosition(index);
    });
    renderListMedia(image, photo);
    title.textContent = photo.address;
    date.textContent = formatDate.format(photo.capturedAt);
    elements.photoList.append(item);
  });
}

function renderRejectedList() {
  elements.photoList.replaceChildren();

  rejectedPhotos.forEach((item) => {
    const listItem = document.createElement("li");
    listItem.className = "rejected-photo";
    listItem.innerHTML = `<strong></strong><small></small>`;
    listItem.querySelector("strong").textContent = item.file.name;
    listItem.querySelector("small").textContent = item.reason;
    elements.photoList.append(listItem);
  });
}

function setPlaybackPosition(position) {
  if (!photos.length) return;

  playbackPosition = clamp(position, 0, photos.length);
  activeIndex = getActiveIndex(playbackPosition);
  if (elements.timelineRange) elements.timelineRange.value = String(activeIndex);

  const photo = photos[activeIndex];
  const currentPoint = getPlaybackPoint(playbackPosition);
  const progressPoints = getProgressPoints(playbackPosition);

  if (progressLine) {
    progressLine.setLatLngs(progressPoints);
  }
  if (activeMarker) {
    activeMarker.setLatLng(currentPoint);
  }

  if (!isMapOnlyMode) {
    elements.activePhoto.hidden = false;
    updatePhotoDetails(photo, currentPoint);
  }

  markers.forEach((marker, index) => {
    marker.setIcon(makePhotoIcon(index + 1, index === activeIndex));
  });

  if (!isMapOnlyMode) {
    [...elements.photoList.querySelectorAll("button")].forEach((button, index) => {
      button.classList.toggle("is-active", index === activeIndex);
    });
  }

  updateCinemaPhoto(photo);

  if (isPlaying) {
    map.setView(currentPoint, getCinemaZoom(), { animate: false });
  } else {
    map.panTo(currentPoint, { animate: true, duration: 0.35 });
  }
}

function playAnimation() {
  if (photos.length < 2) {
    logEvent("Playback skipped", "Need at least two route points.");
    return;
  }

  if (playbackPosition >= photos.length) {
    setPlaybackPosition(0);
  }

  isPlaying = true;
  playbackPhase = playbackPosition % 1 === 0 ? "media" : "travel";
  phaseElapsed = 0;
  logEvent("Animation started", `${photos.length} points.`);
  document.body.classList.add("is-playing-video");
  elements.cinemaPhoto.classList.remove("is-kept-visible");
  elements.cinemaPhoto.hidden = false;
  updateAudioButton();
  if (elements.playIcon) elements.playIcon.textContent = "Ⅱ";
  lastFrameAt = performance.now();
  setPlaybackPosition(playbackPosition);
  animationFrame = requestAnimationFrame(tick);
}

function pauseAnimation(options = {}) {
  isPlaying = false;
  if (animationFrame) logEvent("Animation paused", `Position ${playbackPosition.toFixed(2)}.`);
  document.body.classList.remove("is-playing-video");
  if (elements.cinemaPhoto) {
    elements.cinemaPhoto.classList.toggle("is-kept-visible", Boolean(options.keepCard));
    if (!options.keepCard) elements.cinemaPhoto.hidden = true;
  }
  if (elements.cinemaVideo) elements.cinemaVideo.pause();
  if (elements.playIcon) elements.playIcon.textContent = "▶";
  if (animationFrame) {
    cancelAnimationFrame(animationFrame);
    animationFrame = null;
  }
}

function tick(now) {
  if (!isPlaying) return;

  const speed = Number(elements.speedRange.value);
  const elapsed = (now - lastFrameAt) / 1000;
  lastFrameAt = now;

  if (playbackPhase === "media") {
    const mediaIndex = getActiveIndex(playbackPosition);
    phaseElapsed += elapsed;
    setPlaybackPosition(mediaIndex);

    if (phaseElapsed >= getItemDuration(mediaIndex) / speed) {
      if (mediaIndex >= photos.length - 1) {
        setPlaybackPosition(photos.length);
        pauseAnimation({ keepCard: true });
        logEvent("Animation finished", "Reached the end of the route.");
        return;
      }

      playbackPhase = "travel";
      phaseElapsed = 0;
      setPlaybackPosition(mediaIndex);
    }
  } else {
    const fromIndex = getActiveIndex(playbackPosition);
    phaseElapsed += elapsed;
    const travelProgress = clamp(phaseElapsed / (travelDurationSeconds / speed), 0, 1);

    if (travelProgress >= 1) {
      playbackPhase = "media";
      phaseElapsed = 0;
      setPlaybackPosition(fromIndex + 1);
    } else {
      setPlaybackPosition(fromIndex + travelProgress);
    }
  }

  animationFrame = requestAnimationFrame(tick);
}

function updatePhotoDetails(photo, currentPoint) {
  renderMedia(elements.activeImage, elements.activeVideo, photo, { controls: true });
  elements.activeName.textContent = photo.address;
  elements.activeDate.textContent = formatDate.format(photo.capturedAt);
  elements.activeLocation.textContent = `${currentPoint[0].toFixed(5)}, ${currentPoint[1].toFixed(5)}`;
  elements.currentTime.textContent = formatDate.format(photo.capturedAt);
  elements.totalTime.textContent = formatDate.format(photos.at(-1).capturedAt);
}

function updateCinemaPhoto(photo) {
  if (!photo.objectUrl) {
    elements.cinemaPhoto.hidden = false;
    elements.cinemaImage.hidden = true;
    elements.cinemaVideo.hidden = true;
    elements.cinemaVideo.pause();
    elements.cinemaName.textContent = photo.address;
    elements.cinemaDate.textContent = formatDate.format(photo.capturedAt);
    return;
  }

  elements.cinemaPhoto.hidden = false;
  renderMedia(elements.cinemaImage, elements.cinemaVideo, photo, {
    autoplay: isPlaying && playbackPhase === "media",
    muted: !audioEnabled,
  });
  elements.cinemaName.textContent = photo.address;
  elements.cinemaDate.textContent = formatDate.format(photo.capturedAt);
}

function renderMedia(imageElement, videoElement, photo, options = {}) {
  const isVideo = photo.mediaType === "video";

  imageElement.hidden = isVideo;
  videoElement.hidden = !isVideo;

  if (isVideo) {
    if (videoElement.dataset.mediaId !== photo.id) {
      videoElement.pause();
      videoElement.src = photo.objectUrl;
      videoElement.dataset.mediaId = photo.id;
      videoElement.load();
      videoElement.currentTime = 0;
    }
    videoElement.title = photo.address;
    videoElement.controls = Boolean(options.controls);
    videoElement.muted = options.controls ? false : Boolean(options.muted);
    videoElement.volume = 1;
    videoElement.playsInline = true;
    videoElement.loop = false;
    videoElement.preload = "auto";
    if (options.autoplay) {
      videoElement.play().catch(() => {});
    } else {
      videoElement.pause();
      videoElement.currentTime = Math.min(videoElement.currentTime || 0.1, videoElement.duration || 0.1);
    }
    return;
  }

  videoElement.pause();
  videoElement.removeAttribute("src");
  delete videoElement.dataset.mediaId;
  videoElement.load();
  imageElement.src = photo.objectUrl;
  imageElement.alt = photo.address;
}

function updateAudioButton() {
  if (!elements.audioIcon || !elements.audioButton) return;

  elements.audioIcon.textContent = audioEnabled ? "♪" : "×";
  elements.audioButton.setAttribute("aria-label", audioEnabled ? "Mute audio" : "Unmute audio");
  elements.audioButton.title = audioEnabled ? "Mute audio" : "Unmute audio";
  elements.audioButton.classList.toggle("is-muted", !audioEnabled);
}

function setAudioEnabled(enabled) {
  audioEnabled = enabled;
  updateAudioButton();
  elements.cinemaVideo.muted = !audioEnabled;
  elements.activeVideo.muted = !audioEnabled;
}

function renderListMedia(imageElement, photo) {
  if (photo.mediaType !== "video") {
    imageElement.src = photo.objectUrl;
    imageElement.alt = photo.address;
    return;
  }

  const videoElement = document.createElement("video");
  videoElement.src = photo.objectUrl;
  videoElement.muted = true;
  videoElement.playsInline = true;
  videoElement.preload = "metadata";
  videoElement.controls = false;
  videoElement.title = photo.address;
  imageElement.replaceWith(videoElement);
}

function getActiveIndex(position) {
  return clamp(Math.floor(position), 0, photos.length - 1);
}

function getPlaybackPoint(position) {
  if (position >= photos.length - 1) {
    const lastPhoto = photos.at(-1);
    return [lastPhoto.lat, lastPhoto.lng];
  }

  const startIndex = Math.floor(position);
  const endIndex = Math.min(startIndex + 1, photos.length - 1);
  const segmentProgress = easeInOutCubic(position - startIndex);
  const start = photos[startIndex];
  const end = photos[endIndex];

  return [
    start.lat + (end.lat - start.lat) * segmentProgress,
    start.lng + (end.lng - start.lng) * segmentProgress,
  ];
}

function getProgressPoints(position) {
  if (position >= photos.length - 1) {
    return photos.map((photo) => [photo.lat, photo.lng]);
  }

  const endIndex = Math.floor(position);
  const points = photos.slice(0, endIndex + 1).map((photo) => [photo.lat, photo.lng]);
  const currentPoint = getPlaybackPoint(position);

  if (position > 0 && endIndex < photos.length - 1) {
    points.push(currentPoint);
  }

  return points;
}

function getCinemaZoom() {
  return Math.max(map.getZoom(), photos.length > 1 ? 14 : 11);
}

function easeInOutCubic(value) {
  return value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;
}

function getItemDuration(index) {
  const duration = photos[index]?.durationSeconds;
  return Number.isFinite(duration) && duration > 0 ? duration : 4;
}

function updateStats() {
  if (!elements.photoCount || !elements.routeDistance || !elements.routeSpan) return;

  elements.photoCount.textContent = photos.length.toString();
  elements.routeDistance.textContent = photos.length > 1 ? calculateDistance().toFixed(1) : "0";

  if (photos.length > 1) {
    const elapsed = photos.at(-1).capturedAt.getTime() - photos[0].capturedAt.getTime();
    elements.routeSpan.textContent = Math.max(1, Math.ceil(elapsed / 86_400_000)).toString();
  } else {
    elements.routeSpan.textContent = photos.length ? "1" : "0";
  }
}

async function copyMapOnlyLink() {
  if (photos.length < 2 || elements.shareLinkButton.classList.contains("is-loading")) return;

  setShareButtonLoading(true);
  try {
    logEvent("Generating link", "Uploading route and media.");
    const { link, isCloudShare } = await createMapOnlyLink();
    await navigator.clipboard.writeText(link).catch(() => {
      window.prompt("Copy this map-only link", link);
    });
    setStatus(
      "Link copied",
      isCloudShare
        ? "Anyone with the link can replay the map with photos and videos."
        : "This browser can replay the map with photos and videos.",
    );
    logEvent("Link copied", isCloudShare ? "Cloud playback link is ready." : "Local playback link is ready.");
  } finally {
    setShareButtonLoading(false);
  }
}

function setShareButtonLoading(isLoading) {
  elements.shareLinkButton.classList.toggle("is-loading", isLoading);
  elements.shareLinkButton.disabled = isLoading || photos.length < 2;
  if (elements.shareLinkButtonLabel) {
    elements.shareLinkButtonLabel.textContent = isLoading ? "Uploading media" : "Generate map link";
  }
}

async function createMapOnlyLink() {
  const route = createShareRouteData();
  const cloudShareId = await uploadCloudShare(route).catch((error) => {
    console.warn("Could not upload share", error);
    logEvent("Cloud upload unavailable", "Using local browser fallback.");
    return "";
  });

  if (cloudShareId) {
    const encodedRoute = encodeRoute(route);
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = `share=${cloudShareId}&route=${encodedRoute}`;
    return { isCloudShare: true, link: url.toString() };
  }

  const shareId = crypto.randomUUID();
  await saveSharedRoute(shareId, route).catch((error) => {
    console.warn("Could not save media for shared route", error);
    logEvent("Share media save failed", "Using route fallback in link.");
  });
  const encodedRoute = encodeRoute(route);
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `share=${shareId}&route=${encodedRoute}`;
  return { isCloudShare: false, link: url.toString() };
}

function createShareRouteData() {
  return photos.map((photo, index) => ({
    a: photo.address,
    d: photo.capturedAt.toISOString(),
    m: photo.mediaType,
    n: photo.name,
    t: Math.round(getItemDuration(index) * 10) / 10,
    x: Number(photo.lat.toFixed(6)),
    y: Number(photo.lng.toFixed(6)),
    z: index,
  }));
}

async function loadSharedRoute() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const shareParam = params.get("share");
  const routeParam = params.get("route");
  if (!shareParam && !routeParam) return;

  logEvent("Shared route detected", shareParam ? `Share ${shareParam}` : "Route-only link.");
  const cloudShare = shareParam ? await loadCloudShare(shareParam).catch(() => null) : null;
  const storedRoute = shareParam && !cloudShare ? await loadStoredRoute(shareParam) : null;
  const route = cloudShare?.route || storedRoute || decodeRoute(routeParam);
  if (!route?.length) {
    logEvent("Shared route failed", "No route points found.");
    return;
  }

  isMapOnlyMode = true;
  setAudioEnabled(false);
  elements.mapLoader.hidden = false;
  elements.mapPlayButton.hidden = true;
  document.body.classList.add("map-only-mode");
  requestAnimationFrame(() => {
    map.invalidateSize();
  });
  photos = await Promise.all(
    route
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
      .map(async (point, index) => {
        const objectUrl = cloudShare
          ? getCloudMediaUrl(shareParam, point.z ?? index)
          : shareParam
            ? await loadSharedMediaUrl(shareParam, point.z ?? index)
            : "";
        return {
          address: point.a || formatFallbackAddress(point.x, point.y),
          capturedAt: new Date(point.d || Date.now()),
          durationSeconds: Number.isFinite(point.t) && point.t > 0 ? point.t : 4,
          id: `route-${index}`,
          lat: point.x,
          lng: point.y,
          mediaType: objectUrl ? point.m || "route" : "route",
          name: point.a || `Stop ${index + 1}`,
          objectUrl,
        };
      }),
  );

  renderRoute();
  logEvent("Waiting for map", "Tiles must load before showing play.");
  await waitForMapTiles();
  logEvent("Map ready", "Waiting for user to start playback.");
  elements.mapLoader.hidden = true;
  elements.mapPlayButton.hidden = false;
}

function waitForMapTiles(timeoutMs = 3500) {
  if (mapTilesLoaded && document.querySelectorAll(".leaflet-tile-loaded").length > 0) {
    logEvent("Map tiles already loaded", `${document.querySelectorAll(".leaflet-tile-loaded").length} tiles.`);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      baseLayer.off("load", finish);
      baseLayer.off("tileload", finish);
      clearTimeout(timeout);
      logEvent("Map tile wait ended", `${document.querySelectorAll(".leaflet-tile-loaded").length} tiles loaded.`);
      resolve();
    };
    const timeout = setTimeout(finish, timeoutMs);

    baseLayer.once("load", finish);
    baseLayer.once("tileload", finish);
  });
}

async function uploadCloudShare(route) {
  const formData = new FormData();
  formData.append("route", JSON.stringify(route));
  photos.forEach((photo, index) => {
    if (photo.file) {
      formData.append(`media-${index}`, photo.file, photo.name);
    }
  });

  const response = await fetch("/api/shares", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    throw new Error(`Share upload failed with ${response.status}`);
  }

  const result = await response.json();
  return result.id || "";
}

async function loadCloudShare(shareId) {
  const response = await fetch(`/api/shares/${encodeURIComponent(shareId)}`);
  if (!response.ok) {
    throw new Error(`Share load failed with ${response.status}`);
  }

  return response.json();
}

function getCloudMediaUrl(shareId, index) {
  return `/api/shares/${encodeURIComponent(shareId)}/media/${encodeURIComponent(index)}`;
}

function saveSharedRoute(shareId, route) {
  return withShareStore("readwrite", async (store) => {
    await promisifyRequest(
      store.put({
        id: shareId,
        createdAt: Date.now(),
        files: photos.map((photo) => photo.file),
        route,
      }),
    );
  });
}

async function loadStoredRoute(shareId) {
  const record = await withShareStore("readonly", (store) => promisifyRequest(store.get(shareId)));
  return record?.route ?? null;
}

async function loadSharedMediaUrl(shareId, index) {
  const record = await withShareStore("readonly", (store) => promisifyRequest(store.get(shareId)));
  const file = record?.files?.[index];
  return file ? createPreviewUrl(file) : "";
}

function withShareStore(mode, callback) {
  return openShareDatabase().then(
    (database) =>
      new Promise((resolve, reject) => {
        const transaction = database.transaction("shares", mode);
        const store = transaction.objectStore("shares");
        Promise.resolve(callback(store)).then(resolve, reject);
        transaction.addEventListener("error", () => reject(transaction.error));
      }),
  );
}

function openShareDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("map-your-photos-shares", 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore("shares", { keyPath: "id" });
    });
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

function promisifyRequest(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

function encodeRoute(route) {
  const json = JSON.stringify(route);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeRoute(value) {
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    console.warn("Could not read shared route", error);
    return null;
  }
}

async function addAddresses(items) {
  if (!items.length) return;

  setStatus("Finding addresses", "Matching photo coordinates to nearby places.");

  const addressCache = new Map();
  for (const photo of items) {
    const cacheKey = `${photo.lat.toFixed(4)},${photo.lng.toFixed(4)}`;
    if (!addressCache.has(cacheKey)) {
      addressCache.set(cacheKey, await reverseGeocode(photo.lat, photo.lng));
      await wait(250);
    }
    photo.address = addressCache.get(cacheKey) || formatFallbackAddress(photo.lat, photo.lng);
  }
}

async function reverseGeocode(lat, lng) {
  const params = new URLSearchParams({
    format: "jsonv2",
    lat: String(lat),
    lon: String(lng),
    zoom: "18",
    addressdetails: "1",
  });

  try {
    const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;

    const result = await response.json();
    return formatAddress(result.address) || result.display_name || null;
  } catch (error) {
    console.warn("Could not reverse geocode photo location", error);
    return null;
  }
}

function formatAddress(address = {}) {
  const street = [address.road, address.house_number].filter(Boolean).join(" ");
  const place =
    address.city ||
    address.town ||
    address.village ||
    address.municipality ||
    address.county ||
    address.state;
  const country = address.country_code ? address.country_code.toUpperCase() : address.country;

  return [street, place, country].filter(Boolean).join(", ");
}

function formatFallbackAddress(lat, lng) {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function wait(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function calculateDistance() {
  return photos.slice(1).reduce((sum, photo, index) => {
    const previous = photos[index];
    return sum + haversine(previous.lat, previous.lng, photo.lat, photo.lng);
  }, 0);
}

function haversine(lat1, lng1, lat2, lng2) {
  const radius = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRadians(value) {
  return (value * Math.PI) / 180;
}

function makePhotoIcon(label, isActive = false) {
  return L.divIcon({
    className: "",
    html: `<div class="photo-marker ${isActive ? "is-active" : ""}">${label}</div>`,
    iconSize: isActive ? [34, 34] : [26, 26],
    iconAnchor: isActive ? [17, 17] : [13, 13],
  });
}

function clearMapLayers() {
  markers.forEach((marker) => marker.remove());
  markers = [];
  [routeLine, progressLine, activeMarker].forEach((layer) => layer?.remove());
  routeLine = null;
  progressLine = null;
  activeMarker = null;
}

function setStatus(title, message) {
  elements.statusBox.querySelector("strong").textContent = title;
  elements.statusBox.querySelector("span").textContent = message;
}

function logEvent(title, detail = "") {
  const timestamp = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const message = detail ? `${title}: ${detail}` : title;
  console.info(`[MapYourPhotos ${timestamp}] ${message}`);

  if (!elements.eventLog) return;

  const item = document.createElement("li");
  item.innerHTML = `<time></time><span></span>`;
  item.querySelector("time").textContent = timestamp;
  item.querySelector("span").textContent = message;
  elements.eventLog.prepend(item);

  while (elements.eventLog.children.length > 24) {
    elements.eventLog.lastElementChild.remove();
  }
}

function summarizeRejectedPhotos(items) {
  const counts = items.reduce((summary, item) => {
    summary[item.reason] = (summary[item.reason] ?? 0) + 1;
    return summary;
  }, {});

  return Object.entries(counts)
    .map(([reason, count]) => `${count} ${reason}`)
    .join(", ");
}

function readCaptureDate(value, file) {
  const metadataDate = value instanceof Date ? value : value ? new Date(value) : null;
  if (metadataDate && !Number.isNaN(metadataDate.getTime())) {
    return metadataDate;
  }

  if (file.lastModified) {
    return new Date(file.lastModified);
  }

  return null;
}

async function createPreviewUrl(file) {
  if (isVideoFile(file)) {
    return URL.createObjectURL(file);
  }

  if (!isHeicFile(file) || !globalThis.heic2any) {
    return URL.createObjectURL(file);
  }

  try {
    const converted = await globalThis.heic2any({
      blob: file,
      quality: 0.88,
      toType: "image/jpeg",
    });
    const previewBlob = Array.isArray(converted) ? converted[0] : converted;
    return URL.createObjectURL(previewBlob);
  } catch (error) {
    console.warn(`Could not convert preview for ${file.name}`, error);
    return URL.createObjectURL(file);
  }
}

function readVideoDuration(url) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const finish = (duration) => {
      video.removeAttribute("src");
      video.load();
      resolve(Number.isFinite(duration) && duration > 0 ? duration : 4);
    };

    const timeout = setTimeout(() => finish(4), 2500);
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.addEventListener(
      "loadedmetadata",
      () => {
        clearTimeout(timeout);
        finish(video.duration);
      },
      { once: true },
    );
    video.addEventListener(
      "error",
      () => {
        clearTimeout(timeout);
        finish(4);
      },
      { once: true },
    );
    video.src = url;
  });
}

function isHeicFile(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  return ["heic", "heif"].includes(extension) || ["image/heic", "image/heif"].includes(file.type);
}

function isVideoFile(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  return file.type.startsWith("video/") || ["mov", "mp4", "m4v"].includes(extension);
}

function isSupportedMediaFile(file) {
  return file.type.startsWith("image/") || isHeicFile(file) || isVideoFile(file);
}

function hasCoordinate(value) {
  return Number.isFinite(Number(value)) || Array.isArray(value);
}

function readCoordinate(value, ref) {
  const decimal = Array.isArray(value) ? dmsToDecimal(value) : Number(value);
  if (!Number.isFinite(decimal)) return Number.NaN;
  return ["S", "W"].includes(String(ref).toUpperCase()) ? -Math.abs(decimal) : decimal;
}

function normalizeCoordinates(lat, lng) {
  const currentValid = isValidLatLng(lat, lng);
  const swappedValid = isValidLatLng(lng, lat);

  if (!currentValid && swappedValid) {
    return { lat: lng, lng: lat, swapped: true };
  }

  if (currentValid && swappedValid && looksReversedForIberia(lat, lng)) {
    return { lat: lng, lng: lat, swapped: true };
  }

  return { lat, lng, swapped: false };
}

function isValidLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

function looksReversedForIberia(lat, lng) {
  const reversedLat = lng;
  const reversedLng = lat;
  return reversedLat >= 35 && reversedLat <= 44 && reversedLng >= -12 && reversedLng <= 5 && Math.abs(lat) <= 15;
}

function dmsToDecimal(value) {
  const [degrees = 0, minutes = 0, seconds = 0] = value.map(Number);
  if (![degrees, minutes, seconds].every(Number.isFinite)) return Number.NaN;
  return Math.abs(degrees) + minutes / 60 + seconds / 3600;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
