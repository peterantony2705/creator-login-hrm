/**
 * ============================================================================
 *  geo.js  -  GPS reading, distance maths and the "may this person check in?" decision
 * ============================================================================
 *  Public API (window.GeoService)
 *    CHECK_RULE                   the two rules an employee can be on
 *    VERDICT_STATE                every possible outcome of a check
 *    resolveCheckRule()           Employee_Type text            -> CHECK_RULE
 *    evaluateCheckEligibility()   GPS fix + location + rule     -> verdict
 *    startWatchingPosition()      continuous GPS updates
 *    stopWatchingPosition()       stop those updates
 *    getFreshPosition()           one new GPS reading (used at the moment of check-in/out)
 *    offsetFromOfficeInMetres()   where the person is relative to the office (for the radar)
 *
 *  Rules of this file
 *    - No Creator calls and no screen changes.
 *    - No user-facing sentences: it returns codes and numbers, main.js turns
 *      them into text using config.js.
 *
 *  Data shapes used in this file
 *
 *  @typedef {Object} GpsFix
 *  @property {number} latitude        degrees
 *  @property {number} longitude       degrees
 *  @property {number} accuracyMetres  error radius reported by the device
 *  @property {number} timestamp       milliseconds since 1970
 *
 *  @typedef {Object} OfficeLocation
 *  @property {string} name
 *  @property {number} latitude        degrees (NaN when the admin has not filled it)
 *  @property {number} longitude       degrees (NaN when the admin has not filled it)
 *  @property {number} radiusMetres    allowed distance in metres (NaN when not filled)
 *
 *  @typedef {Object} CheckVerdict
 *  @property {string}  state              one of VERDICT_STATE
 *  @property {boolean} allowed            true = the button may be used
 *  @property {number|null} distanceMetres distance to the office (null when not applicable)
 *  @property {number|null} radiusMetres   allowed radius that was applied
 *  @property {number}  accuracyMetres     GPS error radius
 *  @property {boolean} usingDefaultRadius true when the location had no radius
 *  @property {boolean} requiresNote       true = a note must be collected before the photo (hybrid staff outside)
 * ============================================================================
 */
window.GeoService = (function () {
  "use strict";

  const { geoFence, staffRules } = window.AppConfig;
  const { debugGroup, debugWarn, formatDistance } = window.AppUtils;

  /** Mean radius of the Earth, used by the distance formula. */
  const EARTH_RADIUS_METRES = 6371000;

  /** The two ways an employee can be treated (see config.js, staffRules). */
  const CHECK_RULE = Object.freeze({
    INSIDE_OFFICE_RADIUS: "INSIDE_OFFICE_RADIUS",
    ANYWHERE: "ANYWHERE",
    HYBRID: "HYBRID", // geo-fenced, but outside the radius is allowed with a note
  });

  /** Every outcome evaluateCheckEligibility() can return. */
  const VERDICT_STATE = Object.freeze({
    INSIDE_FENCE: "INSIDE_FENCE", // office staff, within the radius
    OUTSIDE_FENCE: "OUTSIDE_FENCE", // office staff, too far away
    POOR_ACCURACY: "POOR_ACCURACY", // GPS error larger than the allowed maximum
    NO_LOCATION_CONFIGURED: "NO_LOCATION_CONFIGURED", // the office has no valid coordinates
    UNRESTRICTED: "UNRESTRICTED", // field staff, no distance rule
    OUTSIDE_NOTE_REQUIRED: "OUTSIDE_NOTE_REQUIRED", // hybrid staff, too far away: allowed with a note
  });

  /** Browser GeolocationPositionError.code -> key used by config.js texts. */
  const GEOLOCATION_REASON_BY_ERROR_CODE = {
    1: "permissionDenied",
    2: "positionUnavailable",
    3: "timedOut",
  };

  /** Id returned by watchPosition(), kept so the watch can be stopped. */
  let activeWatchId = null;

  /** The most recent fix delivered by the continuous watch, or null. */
  let lastWatchedFix = null;

  /**
   * Maximum age (ms) of a watched fix that is still considered "fresh enough"
   * for a punch. 30 s is generous; the watch typically fires every 1-3 s.
   */
  const PUNCH_MAX_AGE_MS = 30000;

  /* ==========================================================================
   * Maths
   * ========================================================================== */

  /** @param {number} degrees @returns {number} radians */
  const degreesToRadians = (degrees) => (degrees * Math.PI) / 180;

  /**
   * Straight-line distance over the Earth's surface (haversine formula).
   * @param {{latitude:number, longitude:number}} fromPoint
   * @param {{latitude:number, longitude:number}} toPoint
   * @returns {number} metres
   */
  function distanceInMetres(fromPoint, toPoint) {
    const fromLatitude = degreesToRadians(fromPoint.latitude);
    const toLatitude = degreesToRadians(toPoint.latitude);
    const latitudeDifference = toLatitude - fromLatitude;
    const longitudeDifference = degreesToRadians(
      toPoint.longitude - fromPoint.longitude,
    );

    const haversineTerm =
      Math.sin(latitudeDifference / 2) ** 2 +
      Math.cos(fromLatitude) *
        Math.cos(toLatitude) *
        Math.sin(longitudeDifference / 2) ** 2;

    return (
      2 * EARTH_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(haversineTerm)))
    );
  }

  /**
   * How far east and north of the office the person is. Used to place the dot on the radar.
   * @param {GpsFix} gpsFix
   * @param {OfficeLocation} office
   * @returns {{eastMetres:number, northMetres:number}}
   */
  function offsetFromOfficeInMetres(gpsFix, office) {
    const eastMetres =
      degreesToRadians(gpsFix.longitude - office.longitude) *
      EARTH_RADIUS_METRES *
      Math.cos(degreesToRadians(office.latitude));
    const northMetres =
      degreesToRadians(gpsFix.latitude - office.latitude) * EARTH_RADIUS_METRES;
    return { eastMetres, northMetres };
  }

  /**
   * An office is usable only when both coordinates are real numbers inside the valid range.
   * Catches empty fields, typing mistakes and swapped latitude / longitude.
   * @param {OfficeLocation|null} office
   * @returns {boolean}
   */
  function hasValidCoordinates(office) {
    return (
      Boolean(office) &&
      Number.isFinite(office.latitude) &&
      Number.isFinite(office.longitude) &&
      Math.abs(office.latitude) <= 90 &&
      Math.abs(office.longitude) <= 180
    );
  }

  /* ==========================================================================
   * Staff rule
   * ========================================================================== */

  /**
   * Chooses the rule for an employee from the Employee_Type value.
   * @param {string} employeeTypeText  e.g. "Office-Based"
   * @returns {string} CHECK_RULE value
   */
  function resolveCheckRule(employeeTypeText) {
    const normalisedType = String(employeeTypeText || "")
      .trim()
      .toLowerCase();
    const isListedIn = (listedTypes) =>
      listedTypes.some(
        (listedType) => listedType.trim().toLowerCase() === normalisedType,
      );

    if (normalisedType) {
      if (isListedIn(staffRules.officeBasedTypes))
        return CHECK_RULE.INSIDE_OFFICE_RADIUS;
      if (isListedIn(staffRules.fieldBasedTypes)) return CHECK_RULE.ANYWHERE;
      if (isListedIn(staffRules.hybridTypes || [])) return CHECK_RULE.HYBRID;
    }
    debugWarn(
      'Employee_Type "' +
        (employeeTypeText || "") +
        '" is empty or not listed in config.js (staffRules). ' +
        "Using unknownTypeRule: " +
        staffRules.unknownTypeRule,
    );
    return staffRules.unknownTypeRule;
  }

  /* ==========================================================================
   * The decision
   * ========================================================================== */

  /**
   * Builds a verdict object with sensible defaults.
   * @param {Object} values  properties that differ from the defaults
   * @returns {CheckVerdict}
   */
  function buildVerdict(values) {
    return Object.assign(
      {
        state: null,
        allowed: false,
        distanceMetres: null,
        radiusMetres: null,
        accuracyMetres: 0,
        usingDefaultRadius: false,
        requiresNote: false,
      },
      values,
    );
  }

  /**
   * Decides whether the person may check in / out right now.
   *
   *   ANYWHERE rule         -> always allowed (the position is only recorded)
   *   office has no coords  -> blocked (or allowed, see geoFence.blockWhenLocationMissing)
   *   GPS error too large   -> blocked
   *   distance <= radius    -> allowed
   *   otherwise             -> blocked
   *
   * @param {Object} input
   * @param {GpsFix} input.gpsFix
   * @param {OfficeLocation|null} input.office
   * @param {string} input.checkRule  a CHECK_RULE value
   * @returns {CheckVerdict}
   */
  function evaluateCheckEligibility({ gpsFix, office, checkRule }) {
    const accuracyMetres = Math.round(gpsFix.accuracyMetres);
    const isHybrid = checkRule === CHECK_RULE.HYBRID;

    // Field staff: no distance or accuracy criteria.
    if (checkRule === CHECK_RULE.ANYWHERE) {
      return buildVerdict({
        state: VERDICT_STATE.UNRESTRICTED,
        allowed: true,
        accuracyMetres,
      });
    }

    // Office staff, but the admin has not entered usable coordinates for the location.
    if (!hasValidCoordinates(office)) {
      debugGroup("GEO VERDICT: NO_LOCATION_CONFIGURED", "#d1543a", [
        ["Office", office ? office.name : "(none)"],
        [
          "Coordinates",
          office ? office.latitude + ", " + office.longitude : "-",
        ],
        ["Blocked", geoFence.blockWhenLocationMissing],
      ]);
      return buildVerdict({
        state: VERDICT_STATE.NO_LOCATION_CONFIGURED,
        allowed: !geoFence.blockWhenLocationMissing,
        accuracyMetres,
      });
    }

    const distanceMetres = Math.round(distanceInMetres(gpsFix, office));
    const usingDefaultRadius = !(office.radiusMetres > 0);
    const radiusMetres = usingDefaultRadius
      ? geoFence.defaultRadiusMetres
      : office.radiusMetres;

    // Too much GPS uncertainty to trust the position.
    if (gpsFix.accuracyMetres > geoFence.maxGpsErrorMetres) {
      debugGroup("GEO VERDICT: POOR_ACCURACY", "#d99a1e", [
        ["GPS error", "±" + accuracyMetres + " m"],
        ["Maximum allowed", geoFence.maxGpsErrorMetres + " m"],
      ]);
      return buildVerdict({
        state: VERDICT_STATE.POOR_ACCURACY,
        allowed: false,
        distanceMetres,
        radiusMetres,
        accuracyMetres,
        usingDefaultRadius,
      });
    }

    // Hybrid staff are asked for a note only when they are clearly away from the office,
    // so the GPS error is given as benefit of the doubt (geoFence.hybridSubtractGpsErrorFromDistance).
    const subtractGpsError = isHybrid
      ? geoFence.hybridSubtractGpsErrorFromDistance
      : geoFence.subtractGpsErrorFromDistance;
    const distanceUsedForDecision = subtractGpsError
      ? Math.max(0, distanceMetres - gpsFix.accuracyMetres)
      : distanceMetres;
    const isInsideFence = distanceUsedForDecision <= radiusMetres;

    debugGroup(
      isInsideFence
        ? "GEO VERDICT: INSIDE_FENCE (button enabled)"
        : isHybrid
          ? "GEO VERDICT: OUTSIDE_FENCE (hybrid: button enabled, note required)"
          : "GEO VERDICT: OUTSIDE_FENCE (button blocked)",
      isInsideFence ? "#1f9d6b" : "#d1543a",
      [
        ["Office", office.name],
        ["Office position", office.latitude + ", " + office.longitude],
        [
          "Your position",
          gpsFix.latitude.toFixed(6) + ", " + gpsFix.longitude.toFixed(6),
        ],
        ["Distance", formatDistance(distanceMetres)],
        [
          "Allowed radius",
          formatDistance(radiusMetres) +
            (usingDefaultRadius ? " (DEFAULT: no radius on the location)" : ""),
        ],
        ["GPS error", "±" + accuracyMetres + " m"],
      ],
    );

    return buildVerdict({
      state: isInsideFence
        ? VERDICT_STATE.INSIDE_FENCE
        : isHybrid
          ? VERDICT_STATE.OUTSIDE_NOTE_REQUIRED
          : VERDICT_STATE.OUTSIDE_FENCE,
      allowed: isInsideFence || isHybrid,
      requiresNote: !isInsideFence && isHybrid,
      distanceMetres,
      radiusMetres,
      accuracyMetres,
      usingDefaultRadius,
    });
  }

  /* ==========================================================================
   * Reading the GPS
   * ========================================================================== */

  /**
   * Converts the browser's position object into our GpsFix shape.
   * @param {GeolocationPosition} browserPosition
   * @returns {GpsFix}
   */
  function toGpsFix(browserPosition) {
    return {
      latitude: browserPosition.coords.latitude,
      longitude: browserPosition.coords.longitude,
      accuracyMetres: browserPosition.coords.accuracy,
      timestamp: browserPosition.timestamp,
    };
  }

  /**
   * Converts a browser geolocation error into { reasonKey }.
   * reasonKey matches a key under text.geoCard in config.js.
   * @param {GeolocationPositionError|{reasonKey:string}} browserError
   * @returns {{reasonKey:string}}
   */
  function describeGeolocationError(browserError) {
    if (browserError && browserError.reasonKey) return browserError;
    return {
      reasonKey:
        GEOLOCATION_REASON_BY_ERROR_CODE[browserError && browserError.code] ||
        "unknown",
    };
  }

  /** Options handed to the browser for every GPS request. */
  function buildPositionOptions() {
    return {
      enableHighAccuracy: true,
      timeout: geoFence.gpsTimeoutMs,
      maximumAge: 0,
    };
  }

  /**
   * Returns a GPS position that is fresh enough to trust at punch time.
   *
   * Strategy (avoids the 15-second timeout that blocks check-in):
   *   1. If the continuous watch delivered a fix within the last 30 s, use it.
   *      The watch already has high-accuracy mode on, so this is always current.
   *   2. Otherwise fall back to getCurrentPosition() — handles the case where
   *      the watch was not running (keepWatchingPosition = false).
   *
   * @returns {Promise<GpsFix>} rejects with { reasonKey }
   */
  function getFreshPosition() {
    // Use the cached watch fix when it is recent enough.
    if (
      lastWatchedFix &&
      Date.now() - lastWatchedFix.timestamp <= PUNCH_MAX_AGE_MS
    ) {
      debugGroup("GPS PUNCH FIX (from watch)", "#c8973f", [
        [
          "Age",
          Math.round((Date.now() - lastWatchedFix.timestamp) / 1000) + " s ago",
        ],
        ["Latitude", lastWatchedFix.latitude.toFixed(6)],
        ["Longitude", lastWatchedFix.longitude.toFixed(6)],
        ["GPS error", "±" + Math.round(lastWatchedFix.accuracyMetres) + " m"],
      ]);
      return Promise.resolve(lastWatchedFix);
    }

    // No recent cached fix — ask the hardware directly.
    debugGroup("GPS PUNCH FIX (fresh read)", "#c8973f", [
      ["Reason", "No recent watch fix; calling getCurrentPosition"],
    ]);
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject({ reasonKey: "notSupported" });
      navigator.geolocation.getCurrentPosition(
        (browserPosition) => resolve(toGpsFix(browserPosition)),
        (browserError) => reject(describeGeolocationError(browserError)),
        buildPositionOptions(),
      );
    });
  }

  /**
   * Starts receiving GPS positions (continuously when geoFence.keepWatchingPosition is true).
   * @param {function(GpsFix):void} onFix
   * @param {function({reasonKey:string}):void} onError
   */
  function startWatchingPosition(onFix, onError) {
    stopWatchingPosition();
    if (!navigator.geolocation) return onError({ reasonKey: "notSupported" });

    const handleSuccess = (browserPosition) => {
      const gpsFix = toGpsFix(browserPosition);
      lastWatchedFix = gpsFix; // keep a reference for getFreshPosition()
      debugGroup("GPS FIX", "#c8973f", [
        ["Latitude", gpsFix.latitude.toFixed(6)],
        ["Longitude", gpsFix.longitude.toFixed(6)],
        ["GPS error", "±" + Math.round(gpsFix.accuracyMetres) + " m"],
        [
          "Maps link",
          "https://maps.google.com/?q=" +
            gpsFix.latitude +
            "," +
            gpsFix.longitude,
        ],
      ]);
      onFix(gpsFix);
    };
    const handleError = (browserError) =>
      onError(describeGeolocationError(browserError));

    if (geoFence.keepWatchingPosition) {
      activeWatchId = navigator.geolocation.watchPosition(
        handleSuccess,
        handleError,
        buildPositionOptions(),
      );
    } else {
      navigator.geolocation.getCurrentPosition(
        handleSuccess,
        handleError,
        buildPositionOptions(),
      );
    }
  }

  /** Stops the continuous GPS updates, if running. */
  function stopWatchingPosition() {
    if (activeWatchId !== null) {
      navigator.geolocation.clearWatch(activeWatchId);
      activeWatchId = null;
    }
    lastWatchedFix = null;
  }

  return Object.freeze({
    CHECK_RULE,
    VERDICT_STATE,
    resolveCheckRule,
    evaluateCheckEligibility,
    offsetFromOfficeInMetres,
    getFreshPosition,
    startWatchingPosition,
    stopWatchingPosition,
  });
})();
