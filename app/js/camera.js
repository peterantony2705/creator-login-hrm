/**
 * ============================================================================
 *  camera.js  -  photo capture dialog (selfie before check-in / check-out)
 * ============================================================================
 *  Public API (window.CameraCapture)
 *    open(title)  ->  Promise<File | null>      null means the person cancelled
 *
 *  How it works
 *    1. Opens the dialog and asks the browser for the live camera.
 *    2. If the live camera is blocked (common inside Creator's frame), the dialog
 *       offers the phone's own camera app through <input type="file" capture>.
 *    3. The photo is shrunk, optionally stamped with date and time, and turned
 *       into a JPEG File. Sizes and quality come from config.js (photo).
 *
 *  This file only handles the dialog and the image. It never calls Creator.
 * ============================================================================
 */
window.CameraCapture = (function () {
  "use strict";

  const { photo: photoSettings, text: uiText } = window.AppConfig;
  const { byId } = window.AppUtils;

  /** Live camera stream, kept so it can be switched off. */
  let activeMediaStream = null;
  /** Resolves the promise returned by open(). */
  let resolveOpenRequest = null;
  /** The photo the person is currently looking at in the preview step. */
  let capturedPhotoFile = null;
  /** Temporary address of the preview image, released when no longer needed. */
  let previewObjectUrl = null;

  /* ==========================================================================
   * Dialog state
   * ========================================================================== */

  /** Switches the camera off and detaches it from the <video>. */
  function stopCameraStream() {
    if (activeMediaStream) {
      activeMediaStream.getTracks().forEach((track) => track.stop());
      activeMediaStream = null;
    }
    byId("cameraVideo").srcObject = null;
  }

  /** Forgets the current photo and releases its preview address. */
  function discardCapturedPhoto() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    capturedPhotoFile = null;
  }

  /**
   * Shows one step of the dialog.
   * @param {"live"|"preview"|"error"} stepName
   */
  function showStep(stepName) {
    byId("cameraLiveStep").hidden = stepName !== "live";
    byId("cameraPreviewStep").hidden = stepName !== "preview";
    byId("cameraErrorStep").hidden = stepName !== "error";
  }

  /** Shows the error step with a message. */
  function showCameraProblem(message) {
    byId("cameraErrorMessage").textContent = message;
    showStep("error");
  }

  /**
   * Closes the dialog and hands the result to whoever called open().
   * @param {File|null} resultFile
   */
  function closeDialog(resultFile) {
    stopCameraStream();
    if (!resultFile) discardCapturedPhoto();
    else if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    byId("cameraModal").hidden = true;

    const resolvePending = resolveOpenRequest;
    resolveOpenRequest = null;
    if (resolvePending) resolvePending(resultFile);
  }

  /* ==========================================================================
   * Live camera
   * ========================================================================== */

  /** Asks for the front camera and starts the live preview. */
  async function startLiveCamera() {
    showStep("live");
    byId("cameraCaptureButton").disabled = true;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw Object.assign(new Error("Live camera is not supported here."), { name: "NotSupportedError" });
      }
      activeMediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 960 } },
        audio: false,
      });
      const videoElement = byId("cameraVideo");
      videoElement.srcObject = activeMediaStream;
      await videoElement.play();
      byId("cameraCaptureButton").disabled = false;
    } catch (cameraError) {
      stopCameraStream();
      showCameraProblem(
        cameraError && cameraError.name === "NotAllowedError"
          ? uiText.camera.permissionBlocked
          : uiText.camera.liveCameraUnavailable,
      );
    }
  }

  /* ==========================================================================
   * Making the photo
   * ========================================================================== */

  /**
   * Draws an image or video frame onto a canvas (smaller, optionally stamped)
   * and returns it as a JPEG file.
   * @param {CanvasImageSource} imageSource
   * @param {number} sourceWidth
   * @param {number} sourceHeight
   * @returns {Promise<File>}
   */
  function renderPhotoFile(imageSource, sourceWidth, sourceHeight) {
    const shrinkFactor = Math.min(1, photoSettings.longestSidePixels / Math.max(sourceWidth, sourceHeight));
    const canvasWidth = Math.round(sourceWidth * shrinkFactor);
    const canvasHeight = Math.round(sourceHeight * shrinkFactor);

    const canvas = document.createElement("canvas");
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const drawingContext = canvas.getContext("2d");
    drawingContext.drawImage(imageSource, 0, 0, canvasWidth, canvasHeight);

    if (photoSettings.stampDateTime) {
      const stampText = new Date().toLocaleString();
      const fontSize = Math.max(12, Math.round(canvasWidth / 28));
      drawingContext.font = "600 " + fontSize + "px monospace";
      drawingContext.fillStyle = "rgba(0,0,0,.55)";
      drawingContext.fillRect(0, canvasHeight - fontSize * 1.8, canvasWidth, fontSize * 1.8);
      drawingContext.fillStyle = "#fff";
      drawingContext.fillText(stampText, fontSize * 0.5, canvasHeight - fontSize * 0.55);
    }

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (imageBlob) => {
          if (!imageBlob) return reject(new Error(uiText.camera.imageCreationFailed));
          resolve(new File([imageBlob], "photo_" + Date.now() + ".jpg", { type: "image/jpeg" }));
        },
        "image/jpeg",
        photoSettings.jpegQuality,
      );
    });
  }

  /** Shows a finished photo in the preview step. */
  function showPhotoPreview(photoFile) {
    discardCapturedPhoto();
    capturedPhotoFile = photoFile;
    previewObjectUrl = URL.createObjectURL(photoFile);
    byId("cameraPreviewImage").src = previewObjectUrl;
    stopCameraStream();
    showStep("preview");
  }

  /** "Capture" button: freezes the current video frame as the photo. */
  async function captureFromVideo() {
    const videoElement = byId("cameraVideo");
    if (!videoElement.videoWidth) return;
    try {
      showPhotoPreview(await renderPhotoFile(videoElement, videoElement.videoWidth, videoElement.videoHeight));
    } catch (captureError) {
      showCameraProblem(captureError.message);
    }
  }

  /** Phone camera fallback: the person took a photo with the phone's own camera app. */
  function handlePhoneCameraFile(changeEvent) {
    const selectedFile = changeEvent.target.files && changeEvent.target.files[0];
    changeEvent.target.value = ""; // lets the same file be chosen again
    if (!selectedFile) return;

    const loadedImage = new Image();
    const selectedFileUrl = URL.createObjectURL(selectedFile);
    loadedImage.onload = async () => {
      try {
        showPhotoPreview(await renderPhotoFile(loadedImage, loadedImage.naturalWidth, loadedImage.naturalHeight));
      } catch (conversionError) {
        showCameraProblem(conversionError.message);
      }
      URL.revokeObjectURL(selectedFileUrl);
    };
    loadedImage.onerror = () => {
      URL.revokeObjectURL(selectedFileUrl);
      showCameraProblem(uiText.camera.notAnImage);
    };
    loadedImage.src = selectedFileUrl;
  }

  /* ==========================================================================
   * Public
   * ========================================================================== */

  /**
   * Opens the dialog and waits for the person to take a photo or cancel.
   * @param {string} [title]
   * @returns {Promise<File|null>} the JPEG photo, or null when cancelled
   */
  function open(title) {
    return new Promise((resolve) => {
      resolveOpenRequest = resolve;
      discardCapturedPhoto();
      byId("cameraTitle").textContent = title || uiText.camera.titleDefault;
      byId("cameraModal").hidden = false;
      startLiveCamera();
    });
  }

  byId("cameraCaptureButton").addEventListener("click", captureFromVideo);
  byId("cameraCloseButton").addEventListener("click", () => closeDialog(null));
  byId("cameraRetakeButton").addEventListener("click", () => {
    discardCapturedPhoto();
    startLiveCamera();
  });
  byId("cameraUseButton").addEventListener("click", () => closeDialog(capturedPhotoFile));
  byId("cameraFileInput").addEventListener("change", handlePhoneCameraFile);
  byId("cameraRetryButton").addEventListener("click", startLiveCamera);

  return Object.freeze({ open });
})();
