/**
 * ============================================================================
 *  main.js  -  the conductor: connects data, GPS rules and the screen
 * ============================================================================
 *  This file contains the END-TO-END FLOW. The other files each do one job:
 *     config.js  settings        utils.js  helpers        geo.js     GPS + rules
 *     api.js     Zoho Creator    ui.js     screen         camera.js  photo dialog
 *
 *  FLOW A - the widget opens (bootWidget)
 *     1. Check every script file loaded.
 *     2. Connect to Creator, find the employee by email.
 *     3. Read Employee_Type  ->  choose the rule:
 *            Office-Based  ->  INSIDE_OFFICE_RADIUS (geo-fenced)
 *            Field-Based   ->  ANYWHERE             (no distance rule)
 *     4. Load today's attendance records.
 *     5. Office-Based only: load the assigned location (coordinates + radius).
 *     6. Show the screen and start reading the GPS.
 *     7. Every GPS update re-runs the decision and enables / disables the button.
 *
 *  FLOW B - the person presses Check In / Check Out (handlePunchClick)
 *     1. Office-Based / Hybrid: reload the location, so a radius changed a minute ago is respected.
 *     2. Read a brand-new GPS position and run the decision again.
 *     3. Blocked  -> show the reason and stop.
 *     4. Hybrid outside the office: note dialog (15-500 characters). Cancel = nothing is saved.
 *     5. Photo dialog opens (when required in config.js). Cancel = nothing is saved.
 *     6. Allowed  -> Attendance_Sheet: Check In adds a record, Check Out updates the open one
 *                    (time, status, working hours, location, note) through attendance-api.js.
 *     7. Upload the photo to that record (Check_in_Image / Check_Out_Image1).
 *     8. Reload today's records and update the screen.
 * ============================================================================
 */
(function () {
  "use strict";

  /* ==========================================================================
   * 0. SAFETY CHECK - did every script file load?
   *    A missing file otherwise ends in a confusing "X is not defined" error.
   * ========================================================================== */

  /** Each module and the file that defines it. */
  const REQUIRED_MODULES = [
    { globalName: "AppConfig", fileName: "js/config.js" },
    { globalName: "AppUtils", fileName: "js/utils.js" },
    { globalName: "GeoService", fileName: "js/geo.js" },
    { globalName: "CreatorApi", fileName: "js/api.js" },
    { globalName: "AttendanceApi", fileName: "js/attendance-api.js" },
    { globalName: "UiView", fileName: "js/ui.js" },
    { globalName: "CameraCapture", fileName: "js/camera.js" },
    { globalName: "NoteCapture", fileName: "js/note.js" },
  ];

  /**
   * Replaces the loading screen with a message naming the files that did not load.
   * Uses the DOM directly because ui.js itself may be the missing file.
   * @param {string[]} missingFileNames
   */
  function showMissingFilesMessage(missingFileNames) {
    const configuredText =
      window.AppConfig && window.AppConfig.text.bootFailure;
    const title = configuredText
      ? configuredText.title
      : "Widget files missing";
    const message = (
      configuredText
        ? configuredText.message
        : "These files did not load: {files}. Check that every file of the widget zip was uploaded, then reload."
    ).replace("{files}", missingFileNames.join(", "));

    document.getElementById("loadingView").hidden = true;
    document.getElementById("errorTitle").textContent = title;
    document.getElementById("errorMessage").textContent = message;
    document.getElementById("errorView").hidden = false;
  }

  const missingFileNames = REQUIRED_MODULES.filter(
    (requiredModule) => !window[requiredModule.globalName],
  ).map((requiredModule) => requiredModule.fileName);
  if (missingFileNames.length) {
    showMissingFilesMessage(missingFileNames);
    return;
  }

  /* ==========================================================================
   * 1. SHORTCUTS TO THE MODULES
   * ========================================================================== */

  const {
    fieldNames,
    attendanceStatus,
    staffRules,
    photo: photoRules,
    text: uiText,
    creator,
    leave: leaveSettings,
  } = window.AppConfig;
  const { formatTemplate, formatDistance } = window.AppUtils;
  const { CHECK_RULE, VERDICT_STATE } = window.GeoService;

  /** The two things the big button can do. The same words are keys in config.js texts. */
  const PUNCH_TYPE = Object.freeze({
    CHECK_IN: "checkIn",
    CHECK_OUT: "checkOut",
  });

  /**
   * How each decision of geo.js is shown:
   *   cardTextKey  which sentence under text.geoCard
   *   hintTextKey  which sentence under text.punchHint
   *   tone         colour of the location card
   */
  const VERDICT_PRESENTATION = {
    [VERDICT_STATE.INSIDE_FENCE]: {
      cardTextKey: "insideFence",
      hintTextKey: "ready",
      tone: "ok",
    },
    [VERDICT_STATE.UNRESTRICTED]: {
      cardTextKey: "unrestricted",
      hintTextKey: "readyUnrestricted",
      tone: "ok",
    },
    [VERDICT_STATE.OUTSIDE_FENCE]: {
      cardTextKey: "outsideFence",
      hintTextKey: "outsideFence",
      tone: "blocked",
    },
    [VERDICT_STATE.OUTSIDE_NOTE_REQUIRED]: {
      cardTextKey: "hybridOutside",
      hintTextKey: "hybridOutside",
      tone: "warning",
    },
    [VERDICT_STATE.POOR_ACCURACY]: {
      cardTextKey: "poorAccuracy",
      hintTextKey: "poorAccuracy",
      tone: "warning",
    },
    [VERDICT_STATE.NO_LOCATION_CONFIGURED]: {
      cardTextKey: "noLocationConfigured",
      hintTextKey: "noLocationConfigured",
      tone: "warning",
    },
  };

  /* ==========================================================================
   * 2. STATE - everything the widget remembers while it is open
   * ========================================================================== */

  const appState = {
    /** Employee record from Creator (null until loaded). */
    employeeRecord: null,
    /** Text of Employee_Type, e.g. "Office-Based". */
    employeeTypeText: "",
    /** CHECK_RULE that applies to this employee. */
    checkRule: CHECK_RULE.INSIDE_OFFICE_RADIUS,
    /** Add_Location row of the employee (office staff only; null when none matched). */
    assignedLocation: null,
    /** Location name that was looked for (shown in messages). */
    requestedLocationName: "",
    /** Names of all locations found, shown in the debug panel when nothing matched. */
    availableLocationNames: [],
    /** Today's attendance records, oldest first. */
    todayAttendance: [],
    /** Latest GPS position, or null. */
    latestGpsFix: null,
    /** Latest decision of geo.js, or null while waiting for GPS. */
    geoVerdict: null,
    /** Last GPS problem ({ reasonKey }), or null. */
    gpsError: null,
    /** true while a check-in / check-out is being processed. */
    isSubmitting: false,
  };

  /* ==========================================================================
   * 3. SMALL HELPERS
   * ========================================================================== */

  const padTwoDigits = (number) => String(number).padStart(2, "0");

  /**
   * Converts "HH:mm:ss" into seconds.
   * @param {string} workingHoursText
   * @returns {number} 0 when the text is empty or malformed
   */
  function parseWorkingSeconds(workingHoursText) {
    const parts = String(workingHoursText || "").split(":");
    if (parts.length !== 3) return 0;
    return (
      (Number(parts[0]) || 0) * 3600 +
      (Number(parts[1]) || 0) * 60 +
      (Number(parts[2]) || 0)
    );
  }

  /** @param {number} totalSeconds @returns {string} e.g. "04h 30m" */
  function formatHoursAndMinutes(totalSeconds) {
    return (
      padTwoDigits(Math.floor(totalSeconds / 3600)) +
      "h " +
      padTwoDigits(Math.floor((totalSeconds % 3600) / 60)) +
      "m"
    );
  }

  /** @returns {Object|null} the newest attendance record of today */
  function getLatestAttendanceRecord() {
    const records = appState.todayAttendance;
    return records.length ? records[records.length - 1] : null;
  }

  /**
   * What the next press of the big button does: close an open session, otherwise open one.
   * @returns {"checkIn"|"checkOut"}
   */
  function getNextPunchType() {
    const latestRecord = getLatestAttendanceRecord();
    const isSessionOpen =
      latestRecord &&
      latestRecord[fieldNames.attendance.status] === attendanceStatus.checkIn;
    return isSessionOpen ? PUNCH_TYPE.CHECK_OUT : PUNCH_TYPE.CHECK_IN;
  }

  /** @returns {boolean} true for Office-Based and Hybrid staff (they have an assigned office) */
  function usesOfficeLocation() {
    return appState.checkRule !== CHECK_RULE.ANYWHERE;
  }

  /** @returns {string} name of the location for messages */
  function getLocationDisplayName() {
    return appState.assignedLocation
      ? appState.assignedLocation.name
      : appState.requestedLocationName;
  }

  /**
   * True when check-in may go ahead although no GPS position could be read.
   * Only field staff, and only when config.js says location sharing is optional.
   * @returns {boolean}
   */
  function canProceedWithoutGpsFix() {
    return (
      appState.checkRule === CHECK_RULE.ANYWHERE &&
      !staffRules.fieldStaffMustShareLocation
    );
  }

  /**
   * Is the check-in / check-out button usable right now?
   * @returns {boolean}
   */
  function isPunchAllowed() {
    if (appState.geoVerdict && appState.geoVerdict.allowed) return true;
    return canProceedWithoutGpsFix() && appState.gpsError !== null;
  }

  /**
   * Text for any failure, shown in a toast.
   * @param {*} error  a { reasonKey } GPS failure or any other error
   * @returns {string}
   */
  function describeFailure(error) {
    if (error && error.reasonKey) {
      return (uiText.geoCard[error.reasonKey] || uiText.geoCard.unknown)
        .message;
    }
    return window.CreatorApi.describeError(error);
  }

  /* ==========================================================================
   * 4. TURNING A DECISION INTO SENTENCES
   * ========================================================================== */

  /**
   * Builds the card text, hint text and tone for a decision of geo.js.
   * @param {import("./geo.js").CheckVerdict} verdict
   * @param {"checkIn"|"checkOut"} punchType
   * @returns {{tone:string, title:string, message:string, hint:string}}
   */
  function describeVerdict(verdict, punchType) {
    const presentation = VERDICT_PRESENTATION[verdict.state];
    const placeholderValues = {
      office: getLocationDisplayName() || "your office",
      report: creator.reports.locations,
      accuracy: formatDistance(verdict.accuracyMetres),
      distance: formatDistance(verdict.distanceMetres),
      radius: formatDistance(verdict.radiusMetres),
      overBy: formatDistance(verdict.distanceMetres - verdict.radiusMetres),
      action: uiText.punchVerb[punchType],
    };
    const cardText = uiText.geoCard[presentation.cardTextKey];
    const defaultRadiusNote = verdict.usingDefaultRadius
      ? " " + formatTemplate(uiText.notes.defaultRadiusUsed, placeholderValues)
      : "";

    return {
      tone: presentation.tone,
      title: formatTemplate(cardText.title, placeholderValues),
      message:
        formatTemplate(cardText.message, placeholderValues) + defaultRadiusNote,
      hint: formatTemplate(
        uiText.punchHint[presentation.hintTextKey],
        placeholderValues,
      ),
    };
  }

  /**
   * The small line under the big button.
   * @param {"checkIn"|"checkOut"} punchType
   * @returns {string}
   */
  function buildHintText(punchType) {
    const verbPlaceholder = { action: uiText.punchVerb[punchType] };
    if (appState.isSubmitting) return uiText.punchHint.working;
    if (appState.gpsError) {
      return formatTemplate(
        canProceedWithoutGpsFix()
          ? uiText.punchHint.readyWithoutLocation
          : uiText.punchHint.locationNeeded,
        verbPlaceholder,
      );
    }
    if (!appState.geoVerdict) return uiText.punchHint.waitingForLocation;
    return describeVerdict(appState.geoVerdict, punchType).hint;
  }

  /* ==========================================================================
   * 5. DRAWING THE SCREEN
   * ========================================================================== */

  /** Draws the check-in / check-out button for the current state. */
  function renderPunchButton() {
    const punchType = getNextPunchType();
    window.UiView.renderPunchButton({
      punchType,
      isEnabled: isPunchAllowed(),
      isBusy: appState.isSubmitting,
      hintText: buildHintText(punchType),
    });
  }

  /** Draws the status line, today's summary / timeline and the button. */
  function renderAttendanceSection() {
    const latestRecord = getLatestAttendanceRecord();
    const attendanceFields = fieldNames.attendance;
    const latestStatus = latestRecord
      ? latestRecord[attendanceFields.status]
      : "";

    if (latestStatus === attendanceStatus.checkIn) {
      window.UiView.renderStatusCard({
        tone: "checkedIn",
        headline: formatTemplate(uiText.statusCard.checkedIn, {
          time: window.CreatorApi.lookupDisplayText(
            latestRecord[attendanceFields.checkInTime],
          ),
        }),
        detail: formatTemplate(uiText.statusCard.sessionNumber, {
          number: appState.todayAttendance.length,
        }),
      });
    } else if (latestStatus === attendanceStatus.checkOut) {
      window.UiView.renderStatusCard({
        tone: "checkedOut",
        headline: formatTemplate(uiText.statusCard.lastCheckedOut, {
          time: window.CreatorApi.lookupDisplayText(
            latestRecord[attendanceFields.checkOutTime],
          ),
        }),
        detail: "",
      });
    } else {
      window.UiView.renderStatusCard({
        tone: "idle",
        headline: uiText.statusCard.notCheckedIn,
        detail: uiText.statusCard.notCheckedInDetail,
      });
    }

    let totalWorkedSeconds = 0;
    const timelineSessions = appState.todayAttendance.map(
      (attendanceRecord) => {
        const sessionSeconds = parseWorkingSeconds(
          attendanceRecord[attendanceFields.workingHours],
        );
        totalWorkedSeconds += sessionSeconds;
        return {
          checkInText: window.CreatorApi.lookupDisplayText(
            attendanceRecord[attendanceFields.checkInTime],
          ),
          checkOutText: window.CreatorApi.lookupDisplayText(
            attendanceRecord[attendanceFields.checkOutTime],
          ),
          durationText: sessionSeconds
            ? formatHoursAndMinutes(sessionSeconds)
            : "",
          isOpen:
            attendanceRecord[attendanceFields.status] ===
            attendanceStatus.checkIn,
        };
      },
    );

    window.UiView.renderTodayTimeline(timelineSessions);
    window.UiView.renderTodaySummary({
      sessionCount: appState.todayAttendance.length,
      workedText: formatHoursAndMinutes(totalWorkedSeconds),
      distanceText: appState.geoVerdict
        ? formatDistance(appState.geoVerdict.distanceMetres)
        : "—",
    });
    renderPunchButton();
  }

  /** Draws the pill in the header (location name and radius, or "Field staff"). */
  function renderLocationChip() {
    if (appState.checkRule === CHECK_RULE.ANYWHERE) {
      window.UiView.setLocationChip(
        uiText.chip.fieldStaffName,
        uiText.chip.fieldStaffRadius,
      );
      return;
    }
    const radiusMetres = appState.geoVerdict
      ? appState.geoVerdict.radiusMetres
      : null;
    window.UiView.setLocationChip(
      getLocationDisplayName(),
      radiusMetres ? formatDistance(radiusMetres) : "",
    );
  }

  /**
   * True when the page was opened with &debug=1 (or any value except 0 / false / no / off).
   * @returns {boolean}
   */
  function isDebugPanelRequested() {
    const debugValue =
      window.CreatorApi.getPageParameter("debugPanel").toLowerCase();
    return (
      debugValue !== "" && !["0", "false", "no", "off"].includes(debugValue)
    );
  }

  /**
   * Builds the text of the on-screen debug panel: every value the widget used.
   * Shown only when the page is opened with &debug=1.
   * @returns {string}
   */
  function buildDebugReport() {
    const identity = window.CreatorApi.getEmployeeIdentity();
    const reportLines = [];
    reportLines.push(
      "EMPLOYEE  " +
        identity.email +
        " (from " +
        uiText.emailSourceLabel[identity.source] +
        ")",
    );
    reportLines.push(
      "TYPE      " +
        (appState.employeeTypeText || "(empty)") +
        "  =>  rule " +
        appState.checkRule,
    );

    if (usesOfficeLocation()) {
      const location = appState.assignedLocation;
      if (location) {
        reportLines.push(
          "LOCATION  " + location.name + "  (record " + location.recordId + ")",
        );
        reportLines.push(
          'COORDS    latitude as entered="' +
            location.latitudeAsEntered +
            '" => ' +
            location.latitude +
            '  |  longitude as entered="' +
            location.longitudeAsEntered +
            '" => ' +
            location.longitude,
        );
        reportLines.push(
          "RADIUS    as entered=" +
            location.radiusAsEntered +
            " " +
            location.radiusUnitAsEntered +
            "  =>  " +
            (location.radiusMetres > 0
              ? Math.round(location.radiusMetres) + " m"
              : "NOT SET"),
        );
      } else {
        reportLines.push(
          'LOCATION  no match for "' +
            (appState.requestedLocationName || "(none)") +
            '". Found in ' +
            creator.reports.locations +
            ": " +
            (appState.availableLocationNames.join(", ") || "(no rows)"),
        );
      }
    }

    if (appState.gpsError)
      reportLines.push("GPS       problem: " + appState.gpsError.reasonKey);
    if (appState.latestGpsFix) {
      const fix = appState.latestGpsFix;
      reportLines.push(
        "GPS       latitude=" +
          fix.latitude.toFixed(6) +
          "  longitude=" +
          fix.longitude.toFixed(6) +
          "  accuracy=±" +
          Math.round(fix.accuracyMetres) +
          " m",
      );
    }
    if (appState.geoVerdict) {
      reportLines.push(
        "DECISION  " +
          appState.geoVerdict.state +
          "  allowed=" +
          appState.geoVerdict.allowed +
          "  distance=" +
          appState.geoVerdict.distanceMetres +
          " m  radius=" +
          appState.geoVerdict.radiusMetres +
          " m",
      );
    }
    return reportLines.join("\n");
  }

  /** Draws the location card, radar, header pill and debug panel, then the attendance section. */
  function renderGeoSection() {
    const isOfficeRule = usesOfficeLocation();
    window.UiView.setLocationGraphic(isOfficeRule ? "radar" : "pin");

    if (appState.gpsError) {
      const errorText =
        uiText.geoCard[appState.gpsError.reasonKey] || uiText.geoCard.unknown;
      window.UiView.renderGeoCard({
        tone: "error",
        title: errorText.title,
        message: errorText.message,
      });
      window.UiView.clearRadarMarker();
    } else if (!appState.geoVerdict) {
      window.UiView.renderGeoCard({
        tone: "locating",
        title: uiText.geoCard.locating.title,
        message: uiText.geoCard.locating.message,
      });
      window.UiView.clearRadarMarker();
    } else {
      const verdict = appState.geoVerdict;
      const verdictText = describeVerdict(verdict, getNextPunchType());
      window.UiView.renderGeoCard({
        tone: verdictText.tone,
        title: verdictText.title,
        message: verdictText.message,
        distanceMetres: verdict.distanceMetres,
        radiusMetres: verdict.radiusMetres,
        accuracyMetres: verdict.accuracyMetres,
      });

      const canDrawRadarMarker =
        isOfficeRule &&
        appState.assignedLocation &&
        appState.latestGpsFix &&
        verdict.radiusMetres;
      if (canDrawRadarMarker) {
        window.UiView.renderRadarMarker(
          verdict,
          window.GeoService.offsetFromOfficeInMetres(
            appState.latestGpsFix,
            appState.assignedLocation,
          ),
        );
      } else {
        window.UiView.clearRadarMarker();
      }
    }

    renderLocationChip();
    window.UiView.setDebugText(
      isDebugPanelRequested() ? buildDebugReport() : "",
    );
    renderAttendanceSection();
  }

  /* ==========================================================================
   * 6. LOCATION AND GPS
   * ========================================================================== */

  /** Runs geo.js on the latest GPS position, using the current location settings. */
  function refreshVerdict() {
    appState.geoVerdict = appState.latestGpsFix
      ? window.GeoService.evaluateCheckEligibility({
          gpsFix: appState.latestGpsFix,
          office: appState.assignedLocation,
          checkRule: appState.checkRule,
        })
      : null;
  }

  /**
   * Reads the employee's Add_Location row again from Creator.
   * Coordinates or radius may have been edited since the widget opened.
   * Field staff have no assigned office, so nothing is loaded for them.
   * @returns {Promise<void>}
   */
  async function reloadAssignedLocation() {
    if (!usesOfficeLocation()) return;
    const resolved = await window.CreatorApi.resolveAssignedLocation(
      appState.employeeRecord,
    );
    appState.assignedLocation = resolved.location;
    appState.requestedLocationName = resolved.requestedName;
    appState.availableLocationNames = resolved.availableNames;
    refreshVerdict();
  }

  /** @param {import("./geo.js").GpsFix} gpsFix  called for every new GPS position */
  function handleGpsFix(gpsFix) {
    appState.latestGpsFix = gpsFix;
    appState.gpsError = null;
    refreshVerdict();
    renderGeoSection();
  }

  /** @param {{reasonKey:string}} gpsError  called when the GPS cannot be read */
  function handleGpsError(gpsError) {
    appState.latestGpsFix = null;
    appState.geoVerdict = null;
    appState.gpsError = gpsError;
    renderGeoSection();
  }

  /** Clears the last result and starts reading the GPS. */
  function startLocationTracking() {
    appState.gpsError = null;
    appState.geoVerdict = null;
    renderGeoSection();
    window.GeoService.startWatchingPosition(handleGpsFix, handleGpsError);
  }

  /* ==========================================================================
   * 7. FLOW B - CHECK IN / CHECK OUT
   * ========================================================================== */

  /** Console trace of the button flow, so a step that did not happen is easy to spot. */
  function logStep(message) {
    if (window.AppConfig.debug.logToConsole)
      console.log("[Attendance flow] " + message);
  }

  /** Runs when the person presses the big button. See the FLOW B list at the top of this file. */
  async function handlePunchClick() {
    if (appState.isSubmitting) return;
    appState.isSubmitting = true;
    renderPunchButton();

    try {
      const punchType = getNextPunchType();
      logStep("button pressed: " + punchType + ", rule " + appState.checkRule);

      // Step 1 - latest location settings (office and hybrid staff)
      await reloadAssignedLocation();

      // Step 2 - brand-new GPS position and a fresh decision
      let freshGpsFix = null;
      try {
        freshGpsFix = await window.GeoService.getFreshPosition();
      } catch (gpsFailure) {
        logStep(
          "GPS failed: " +
            (gpsFailure && gpsFailure.reasonKey
              ? gpsFailure.reasonKey
              : window.CreatorApi.describeError(gpsFailure)),
        );
        if (!canProceedWithoutGpsFix()) throw gpsFailure;
      }
      logStep(
        "GPS fix " +
          (freshGpsFix
            ? freshGpsFix.latitude.toFixed(5) +
              "," +
              freshGpsFix.longitude.toFixed(5) +
              " +/-" +
              Math.round(freshGpsFix.accuracyMetres) +
              " m"
            : "none"),
      );

      let verdict = null;
      if (freshGpsFix) {
        appState.latestGpsFix = freshGpsFix;
        appState.gpsError = null;
        verdict = window.GeoService.evaluateCheckEligibility({
          gpsFix: freshGpsFix,
          office: appState.assignedLocation,
          checkRule: appState.checkRule,
        });
        appState.geoVerdict = verdict;
        renderGeoSection();
      }

      // Step 3 - blocked (nothing is asked from the person, so no photo is wasted)
      if (verdict && !verdict.allowed) {
        logStep("blocked by rule: " + verdict.state);
        window.UiView.showToast(
          describeVerdict(verdict, punchType).message,
          "error",
        );
        return;
      }

      // Step 4 - note (hybrid staff outside the office only; cancel = nothing is saved)
      let noteText = "";
      if (verdict && verdict.requiresNote) {
        noteText = await window.NoteCapture.open({
          title:
            punchType === PUNCH_TYPE.CHECK_IN
              ? uiText.note.titleCheckIn
              : uiText.note.titleCheckOut,
          intro: formatTemplate(uiText.note.intro, {
            office: getLocationDisplayName() || "your office",
          }),
        });
        if (noteText === null) {
          logStep("note cancelled - nothing saved");
          window.UiView.showToast(uiText.toast.noteCancelled, "error");
          return;
        }
        logStep("note added (" + noteText.length + " characters)");
      }

      // Step 5 - photo (cancel = nothing is saved)
      const isPhotoRequired =
        punchType === PUNCH_TYPE.CHECK_IN
          ? photoRules.requiredOnCheckIn
          : photoRules.requiredOnCheckOut;
      let capturedPhotoFile = null;
      if (isPhotoRequired) {
        capturedPhotoFile = await window.CameraCapture.open(
          punchType === PUNCH_TYPE.CHECK_IN
            ? uiText.camera.titleCheckIn
            : uiText.camera.titleCheckOut,
        );
        if (!capturedPhotoFile) {
          logStep("photo cancelled - nothing saved");
          window.UiView.showToast(uiText.toast.photoCancelled, "error");
          return;
        }
        logStep("photo taken (" + capturedPhotoFile.size + " bytes)");
      }

      // Step 6 - save to the Attendance module (check-in adds a record, check-out updates the open one)
      logStep("saving to Attendance_Sheet");
      const openRecord = getLatestAttendanceRecord();
      const savedRecordId =
        punchType === PUNCH_TYPE.CHECK_IN
          ? await window.AttendanceApi.saveCheckIn({
              employeeRecordId: appState.employeeRecord.ID,
              gpsFix: freshGpsFix,
              note: noteText,
            })
          : await window.AttendanceApi.saveCheckOut({
              openRecord,
              gpsFix: freshGpsFix,
              note: noteText,
            });
      logStep("saved record " + savedRecordId);

      // Step 7 - attach the photo (a failure here must not hide that the check-in itself was saved)
      let isPhotoUploadFailed = false;
      if (capturedPhotoFile) {
        try {
          await window.AttendanceApi.uploadPhoto({
            punchType,
            recordId: savedRecordId,
            photoFile: capturedPhotoFile,
          });
        } catch (uploadError) {
          isPhotoUploadFailed = true;
          console.error(uploadError);
        }
      }

      // Step 8 - refresh the screen
      appState.todayAttendance = await window.AttendanceApi.fetchTodayRecords(
        appState.employeeRecord.ID,
      );
      renderAttendanceSection();
      window.UiView.showToast(
        isPhotoUploadFailed
          ? uiText.toast.photoUploadFailed
          : uiText.toast[punchType],
        isPhotoUploadFailed ? "error" : "success",
      );
    } catch (error) {
      logStep("FAILED: " + describeFailure(error));
      window.UiView.showToast(describeFailure(error), "error");
    } finally {
      appState.isSubmitting = false;
      renderPunchButton();
    }
  }

  /* ==========================================================================
   * 8. FLOW A - START-UP
   * ========================================================================== */

  /** Apply Leave button: only redirects. Super admins (matched by Creator login email) get their own link. */
  function handleLeaveClick() {
    const loginEmail = window.CreatorApi.getLoginEmail().toLowerCase();
    const isSuperAdmin = leaveSettings.superAdminEmails.some(
      (adminEmail) => adminEmail.trim().toLowerCase() === loginEmail,
    );
    window.CreatorApi.openUrlInParentWindow(
      isSuperAdmin ? leaveSettings.superAdminUrl : leaveSettings.regularUrl,
      leaveSettings.openIn,
    );
  }

  /**
   * Builds the profile shown in the header.
   * @param {Object} employeeRecord
   * @returns {{initials:string, displayName:string, details:string}}
   */
  function buildProfile(employeeRecord) {
    const employeeFields = fieldNames.employee;
    const firstName = employeeRecord[employeeFields.firstName] || "";
    const lastName = employeeRecord[employeeFields.lastName] || "";
    const fullName = (firstName + " " + lastName).trim();

    return {
      initials:
        ((firstName[0] || "") + (lastName[0] || "")).toUpperCase() || "?",
      displayName: employeeRecord[employeeFields.preferredName] || fullName,
      details: [
        employeeRecord[employeeFields.employeeCode],
        window.CreatorApi.lookupDisplayText(
          employeeRecord[employeeFields.designation],
        ),
        window.CreatorApi.lookupDisplayText(
          employeeRecord[employeeFields.department],
        ),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  }

  /** Loads everything the screen needs, then starts the GPS. */
  async function bootWidget() {
    window.UiView.showView("loading");
    try {
      await window.CreatorApi.initialise();

      const identity = window.CreatorApi.getEmployeeIdentity();
      const employeeRecord = await window.CreatorApi.fetchEmployee();
      if (!employeeRecord) {
        window.UiView.showError(
          uiText.employeeNotFound.title,
          formatTemplate(uiText.employeeNotFound.message, {
            report: creator.reports.employees,
            email: identity.email,
            field: fieldNames.employee.email,
            source: uiText.emailSourceLabel[identity.source],
          }),
        );
        return;
      }

      appState.employeeRecord = employeeRecord;
      appState.employeeTypeText = window.CreatorApi.lookupDisplayText(
        employeeRecord[fieldNames.employee.employeeType],
      );
      appState.checkRule = window.GeoService.resolveCheckRule(
        appState.employeeTypeText,
      );

      window.UiView.renderEmployeeProfile(buildProfile(employeeRecord));
      try {
        appState.todayAttendance = await window.AttendanceApi.fetchTodayRecords(
          employeeRecord.ID,
        );
      } catch (attendanceError) {
        console.warn(
          "[Attendance flow] Could not read today's attendance, defaulting to [] to allow check-in:",
          attendanceError,
        );
        appState.todayAttendance = [];
      }
      await reloadAssignedLocation();

      window.UiView.showView("main");
      startLocationTracking();
    } catch (error) {
      window.UiView.showError(
        uiText.loadFailedTitle,
        window.CreatorApi.describeError(error),
      );
    }
  }

  /** Retry button: reload the location and restart the GPS (or restart everything if loading failed). */
  async function handleRetry() {
    window.GeoService.stopWatchingPosition();
    if (!appState.employeeRecord) return bootWidget();
    try {
      await reloadAssignedLocation();
    } catch (error) {
      window.UiView.showToast(window.CreatorApi.describeError(error), "error");
    }
    startLocationTracking();
  }

  /* ==========================================================================
   * 9. GO
   * ========================================================================== */

  window.UiView.applyTheme();
  window.UiView.startClock();
  window.UiView.bindPunchButton(handlePunchClick);
  window.UiView.bindRetryButtons(handleRetry);
  window.UiView.bindLeaveButton(handleLeaveClick);

  // Coming back to the tab: settings or position may have changed meanwhile.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !appState.employeeRecord) return;
    reloadAssignedLocation()
      .catch(() => {})
      .then(startLocationTracking);
  });

  bootWidget();
})();
