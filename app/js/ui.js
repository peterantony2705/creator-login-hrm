/**
 * ============================================================================
 *  ui.js  -  draws the screen. Nothing else.
 * ============================================================================
 *  Rules of this file
 *    - It only changes the page (text, classes, visibility).
 *    - No Creator calls and no location decisions: main.js tells it what to show.
 *    - Text is always written with textContent, so employee data can never inject HTML.
 *
 *  Public API (window.UiView)
 *    applyTheme()  startClock()  showView()  showError()
 *    renderEmployeeProfile()  setLocationChip()  renderStatusCard()
 *    renderTodaySummary()  renderTodayTimeline()
 *    renderGeoCard()  setLocationGraphic()  renderRadarMarker()  clearRadarMarker()
 *    renderPunchButton()  showToast()  setDebugText()
 *    bindPunchButton()  bindRetryButtons()  bindLeaveButton()
 * ============================================================================
 */
window.UiView = (function () {
  "use strict";

  const {
    ui: uiSettings,
    text: uiText,
    app: appSettings,
    leave: leaveSettings,
  } = window.AppConfig;
  const { byId, formatDistance } = window.AppUtils;

  const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTH_NAMES = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  /** The radar fence circle has a radius of 70 drawing units; the whole radar is 100 either side of the centre. */
  const RADAR_FENCE_RADIUS_UNITS = 70;
  const RADAR_MARKER_LIMIT_UNITS = 88;
  const RADAR_ACCURACY_CIRCLE_LIMIT_UNITS = 36;

  /** Maps a tone given by main.js to the CSS class that colours the element. */
  const STATUS_DOT_CLASS = {
    checkedIn: "status-dot--checked-in",
    checkedOut: "status-dot--checked-out",
    idle: "status-dot--idle",
  };
  const GEO_CARD_CLASS = {
    locating: "geo-card--locating",
    ok: "geo-card--ok",
    blocked: "geo-card--blocked",
    warning: "geo-card--warning",
    error: "geo-card--error",
  };

  const padTwoDigits = (number) => String(number).padStart(2, "0");

  /* ==========================================================================
   * Theme, header and clock
   * ========================================================================== */

  /**
   * Copies the colours of config.js (ui.theme) into CSS variables, and applies
   * the optional-section switches of config.js.
   */
  function applyTheme() {
    Object.keys(uiSettings.theme).forEach((colourName) => {
      const cssVariableName =
        "--" +
        colourName.replace(/[A-Z]/g, (capital) => "-" + capital.toLowerCase());
      document.documentElement.style.setProperty(
        cssVariableName,
        uiSettings.theme[colourName],
      );
    });
    byId("headerLabel").textContent = appSettings.headerLabel;
    byId("summaryTiles").hidden = !uiSettings.showTodaySummary;
    byId("timelineCard").hidden = !uiSettings.showTodayTimeline;
    byId("leaveArea").hidden = !(leaveSettings && leaveSettings.enabled);
    byId("leaveButtonLabel").textContent = uiText.leaveButton.label;
  }

  /** @returns {string} "Good morning" / "Good afternoon" / "Good evening" */
  function pickGreeting() {
    const hourNow = new Date().getHours();
    if (hourNow < 12) return uiText.greeting.morning;
    return hourNow < 17 ? uiText.greeting.afternoon : uiText.greeting.evening;
  }

  /** Starts the live clock in the header. */
  function startClock() {
    function refreshClock() {
      const now = new Date();
      const hourOnTwelveHourClock = now.getHours() % 12 || 12;
      byId("clockHoursMinutes").textContent =
        padTwoDigits(hourOnTwelveHourClock) +
        ":" +
        padTwoDigits(now.getMinutes());
      byId("clockSeconds").textContent = padTwoDigits(now.getSeconds());
      byId("clockMeridiem").textContent = now.getHours() < 12 ? "AM" : "PM";
      byId("clockDate").textContent =
        WEEKDAY_NAMES[now.getDay()] +
        ", " +
        now.getDate() +
        " " +
        MONTH_NAMES[now.getMonth()] +
        " " +
        now.getFullYear();
    }
    refreshClock();
    setInterval(refreshClock, uiSettings.clockRefreshMs);
  }

  /**
   * Shows the employee's name, initials and details in the header.
   * @param {{initials:string, displayName:string, details:string}} profile
   */
  function renderEmployeeProfile({ initials, displayName, details }) {
    byId("avatarInitials").textContent = initials;
    byId("greetingText").textContent = pickGreeting();
    byId("employeeName").textContent = displayName;
    byId("employeeDetails").textContent = details;
    byId("pageHeader").classList.remove("is-loading");
  }

  /**
   * Updates the pill in the header (location name and allowed radius).
   * @param {string} locationName
   * @param {string} radiusText  e.g. "500 m", or "" to hide
   */
  function setLocationChip(locationName, radiusText) {
    byId("locationChipName").textContent = locationName || "—";
    byId("locationChipRadius").textContent = radiusText
      ? " · " + radiusText
      : "";
  }

  /* ==========================================================================
   * Views
   * ========================================================================== */

  /**
   * Shows one of the three views and hides the others.
   * @param {"loading"|"main"|"error"} viewName
   */
  function showView(viewName) {
    byId("loadingView").hidden = viewName !== "loading";
    byId("mainView").hidden = viewName !== "main";
    byId("errorView").hidden = viewName !== "error";
  }

  /**
   * Shows the error view.
   * @param {string} title
   * @param {string} message
   */
  function showError(title, message) {
    byId("errorTitle").textContent = title;
    byId("errorMessage").textContent = message;
    showView("error");
  }

  /* ==========================================================================
   * Status line, summary and timeline
   * ========================================================================== */

  /**
   * Draws the one-line status ("Checked in at 09:02 AM").
   * @param {{tone:"checkedIn"|"checkedOut"|"idle", headline:string, detail:string}} status
   */
  function renderStatusCard({ tone, headline, detail }) {
    byId("statusDot").className = "status-dot " + STATUS_DOT_CLASS[tone];
    byId("statusHeadline").textContent = headline;
    byId("statusDetail").textContent = detail || "";
  }

  /**
   * Fills the three summary tiles (only when ui.showTodaySummary is true).
   * @param {{sessionCount:number, workedText:string, distanceText:string}} summary
   */
  function renderTodaySummary({ sessionCount, workedText, distanceText }) {
    if (!uiSettings.showTodaySummary) return;
    byId("tileSessions").textContent = sessionCount;
    byId("tileWorked").textContent = workedText;
    byId("tileDistance").textContent = distanceText;
  }

  /**
   * Draws today's sessions (only when ui.showTodayTimeline is true).
   * @param {Array<{checkInText:string, checkOutText:string, durationText:string, isOpen:boolean}>} sessions oldest first
   */
  function renderTodayTimeline(sessions) {
    if (!uiSettings.showTodayTimeline) return;
    const timelineList = byId("timelineList");
    timelineList.textContent = "";

    if (!sessions.length) {
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "timeline__empty";
      emptyMessage.textContent = uiText.todayTimeline.empty;
      timelineList.appendChild(emptyMessage);
      return;
    }

    sessions.forEach((session, sessionIndex) => {
      const row = document.createElement("div");
      row.className = "timeline__row" + (session.isOpen ? " is-open" : "");

      const dot = document.createElement("span");
      dot.className = "timeline__dot";

      const timesLine = document.createElement("div");
      timesLine.className = "timeline__times";
      timesLine.textContent =
        (session.checkInText || "—") +
        "  →  " +
        (session.isOpen ? "…" : session.checkOutText || "—");

      const detailLine = document.createElement("div");
      detailLine.className = "timeline__detail";
      const detailSuffix = session.isOpen
        ? " · " + uiText.todayTimeline.inProgress
        : session.durationText
          ? " · " + session.durationText
          : "";
      detailLine.textContent = "#" + (sessionIndex + 1) + detailSuffix;

      const textColumn = document.createElement("div");
      textColumn.appendChild(timesLine);
      textColumn.appendChild(detailLine);
      row.appendChild(dot);
      row.appendChild(textColumn);
      timelineList.appendChild(row);
    });
  }

  /* ==========================================================================
   * Location card and radar
   * ========================================================================== */

  /**
   * Draws the location card.
   * @param {Object} card
   * @param {"locating"|"ok"|"blocked"|"warning"|"error"} card.tone  colours the card
   * @param {string} card.title
   * @param {string} card.message
   * @param {number|null} [card.distanceMetres]
   * @param {number|null} [card.radiusMetres]
   * @param {number|null} [card.accuracyMetres]
   */
  function renderGeoCard({
    tone,
    title,
    message,
    distanceMetres = null,
    radiusMetres = null,
    accuracyMetres = null,
  }) {
    byId("geoCard").className = "card geo-card " + GEO_CARD_CLASS[tone];
    byId("geoTitle").textContent = title;
    byId("geoMessage").textContent = message || "";
    // No distance to show (still locating, GPS error, or field staff): hide the big number row.
    byId("geoDistanceRow").hidden = distanceMetres == null && !radiusMetres;
    byId("geoDistance").textContent =
      distanceMetres != null ? formatDistance(distanceMetres) : "—";
    byId("geoDistanceLimit").textContent = radiusMetres
      ? "of " + formatDistance(radiusMetres) + " allowed"
      : "";
    byId("geoAccuracy").textContent =
      accuracyMetres != null ? "GPS ±" + formatDistance(accuracyMetres) : "";
  }

  /**
   * Chooses the drawing on the left of the location card.
   *   "radar" - office staff: the office in the centre and the allowed radius around it
   *   "pin"   - field staff: no office to measure from, so a plain location pin
   * @param {"radar"|"pin"} graphicName
   */
  function setLocationGraphic(graphicName) {
    byId("radarSvg").toggleAttribute("hidden", graphicName !== "radar");
    byId("fieldPinSvg").toggleAttribute("hidden", graphicName !== "pin");
  }

  /**
   * Moves the blue "you" dot on the radar. The dashed circle is the allowed radius.
   * @param {{radiusMetres:number, accuracyMetres:number}} verdict
   * @param {{eastMetres:number, northMetres:number}} offsetFromOffice
   */
  function renderRadarMarker(verdict, offsetFromOffice) {
    const unitsPerMetre = RADAR_FENCE_RADIUS_UNITS / verdict.radiusMetres;
    let horizontalUnits = offsetFromOffice.eastMetres * unitsPerMetre;
    let verticalUnits = -offsetFromOffice.northMetres * unitsPerMetre; // north is up
    const unitsFromCentre = Math.hypot(horizontalUnits, verticalUnits);
    const isBeyondRadar = unitsFromCentre > RADAR_MARKER_LIMIT_UNITS;

    if (isBeyondRadar) {
      horizontalUnits =
        (horizontalUnits / unitsFromCentre) * RADAR_MARKER_LIMIT_UNITS;
      verticalUnits =
        (verticalUnits / unitsFromCentre) * RADAR_MARKER_LIMIT_UNITS;
    }

    const marker = byId("radarYouMarker");
    marker.style.transform =
      "translate(" +
      horizontalUnits.toFixed(1) +
      "px," +
      verticalUnits.toFixed(1) +
      "px)";
    marker.classList.add("is-visible");
    marker.classList.toggle("is-beyond-radar", isBeyondRadar);

    const accuracyUnits = Math.min(
      Math.max(verdict.accuracyMetres * unitsPerMetre, 0),
      RADAR_ACCURACY_CIRCLE_LIMIT_UNITS,
    );
    byId("radarAccuracyCircle").setAttribute("r", accuracyUnits.toFixed(1));
  }

  /** Hides the "you" dot (no position yet, or no office). */
  function clearRadarMarker() {
    byId("radarYouMarker").classList.remove("is-visible");
    byId("radarAccuracyCircle").setAttribute("r", 0);
  }

  /* ==========================================================================
   * Button, toast, debug panel
   * ========================================================================== */

  /**
   * Draws the big check-in / check-out button.
   * @param {Object} button
   * @param {"checkIn"|"checkOut"} button.punchType  decides colour and label
   * @param {boolean} button.isEnabled
   * @param {boolean} button.isBusy      true while saving
   * @param {string} button.hintText     small line under the button
   */
  function renderPunchButton({ punchType, isEnabled, isBusy, hintText }) {
    const buttonElement = byId("punchButton");
    const typeClass =
      punchType === "checkIn"
        ? "punch-button--check-in"
        : "punch-button--check-out";
    buttonElement.className =
      "punch-button " +
      typeClass +
      (isBusy ? " is-busy" : "") +
      (isEnabled && !isBusy ? " is-ready" : "");
    buttonElement.disabled = !isEnabled || isBusy;
    byId("punchLabel").textContent = isBusy
      ? "…"
      : uiText.punchButton[punchType];
    byId("punchHint").textContent = hintText || "";
  }

  let toastHideTimer = null;

  /**
   * Shows a short message at the bottom of the screen.
   * @param {string} message
   * @param {"success"|"error"|"info"} [tone]
   */
  function showToast(message, tone = "info") {
    const toastElement = byId("toastMessage");
    toastElement.textContent = message;
    toastElement.className = "toast toast--" + tone + " is-visible";
    clearTimeout(toastHideTimer);
    toastHideTimer = setTimeout(
      () => toastElement.classList.remove("is-visible"),
      uiSettings.toastDurationMs,
    );
  }

  /**
   * Fills the on-screen debug panel. Empty text hides it.
   * @param {string} debugText
   */
  function setDebugText(debugText) {
    const debugPanel = byId("debugPanel");
    debugPanel.hidden = !debugText;
    debugPanel.textContent = debugText || "";
  }

  /* ==========================================================================
   * Events
   * ========================================================================== */

  /** @param {function():void} clickHandler runs when the check-in / check-out button is pressed */
  function bindPunchButton(clickHandler) {
    byId("punchButton").addEventListener("click", clickHandler);
  }

  /** @param {function():void} clickHandler runs when either Retry button is pressed */
  function bindRetryButtons(clickHandler) {
    byId("retryLocationButton").addEventListener("click", clickHandler);
    byId("errorRetryButton").addEventListener("click", clickHandler);
  }

  /** @param {function():void} clickHandler runs when the Apply Leave button is pressed */
  function bindLeaveButton(clickHandler) {
    byId("leaveButton").addEventListener("click", clickHandler);
  }

  return Object.freeze({
    applyTheme,
    startClock,
    showView,
    showError,
    renderEmployeeProfile,
    setLocationChip,
    renderStatusCard,
    renderTodaySummary,
    renderTodayTimeline,
    renderGeoCard,
    setLocationGraphic,
    renderRadarMarker,
    clearRadarMarker,
    renderPunchButton,
    showToast,
    setDebugText,
    bindPunchButton,
    bindRetryButtons,
    bindLeaveButton,
  });
})();
