/**
 * ============================================================================
 *  attendance-api.js  -  every call that reads or writes the ATTENDANCE module
 * ============================================================================
 *  The widget talks to the Attendance_Sheet form (one record per work session):
 *
 *      Check In   ->  a NEW Attendance_Sheet record is added
 *                     (employee, date, check-in time, status, check-in location)
 *                 ->  the check-in photo is uploaded to Check_in_Image
 *
 *      Check Out  ->  the SAME record is UPDATED
 *                     (check-out time, status, working hours, check-out location)
 *                 ->  the check-out photo is uploaded to Check_Out_Image1
 *
 *  Public API (window.AttendanceApi)
 *    fetchTodayRecords(employeeRecordId)   today's sessions of the employee, oldest first
 *    saveCheckIn(input)                    add the session record      -> record ID
 *    saveCheckOut(input)                   close the session record    -> record ID
 *    uploadPhoto(input)                    attach the photo to the record
 *    describeLocationText(gpsFix)          the text stored in the *_Location field
 *
 *  Zoho JS API v2 calls used
 *    ZOHO.CREATOR.DATA.getRecords()        (through CreatorApi.readRecords)
 *    ZOHO.CREATOR.DATA.addRecords()        -> { code: 3000, data: { ID } }
 *    ZOHO.CREATOR.DATA.updateRecordById()  -> { code: 3000, data: { ID } }
 *    ZOHO.CREATOR.FILE.uploadFile()        -> { code: 3000 }
 *
 *  Field names, the form name and the date / time formats all come from
 *  config.js (creator.forms.attendance, fieldNames.attendance, attendanceFormats).
 *  No other file writes to the Attendance module.
 *
 *  Every call writes a line to the browser console (prefix "[Attendance API]")
 *  so a missing request can be seen immediately.
 * ============================================================================
 */
window.AttendanceApi = (function () {
  "use strict";

  const { creator, fieldNames, attendanceStatus, attendanceFormats } =
    window.AppConfig;
  const {
    readRecords,
    getAppLinkName,
    assertSuccess,
    describeError,
    isNoRecordsResponse,
  } = window.CreatorApi;

  const attendanceFields = fieldNames.attendance;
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

  /* ==========================================================================
   * 1. Formatting values the way Creator expects them
   * ========================================================================== */

  /** @param {number} number @returns {string} two digits, e.g. 7 -> "07" */
  function padTwoDigits(number) {
    return String(number).padStart(2, "0");
  }

  /**
   * Date as Creator expects it, using the format in config.js.
   * Supported tokens: dd, MMM, yyyy.
   * @param {Date} date
   * @returns {string} e.g. "18-Nov-2026"
   */
  function formatDate(date) {
    return attendanceFormats.date
      .replace("dd", padTwoDigits(date.getDate()))
      .replace("MMM", MONTH_NAMES[date.getMonth()])
      .replace("yyyy", String(date.getFullYear()));
  }

  /**
   * Time as Creator expects it, using the format in config.js.
   * Supported tokens: HH, hh, mm, ss, a.
   * @param {Date} date
   * @returns {string} e.g. "14:05:09"
   */
  function formatTime(date) {
    const hours24 = date.getHours();
    const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
    return attendanceFormats.time
      .replace("HH", padTwoDigits(hours24))
      .replace("hh", padTwoDigits(hours12))
      .replace("mm", padTwoDigits(date.getMinutes()))
      .replace("ss", padTwoDigits(date.getSeconds()))
      .replace("a", hours24 < 12 ? "AM" : "PM");
  }

  /**
   * Seconds since midnight from a time text such as "09:15:00", "9:15 AM" or "09:15:00 PM".
   * @param {string} timeText
   * @returns {number|null} null when the text cannot be understood
   */
  function parseSecondsSinceMidnight(timeText) {
    const match = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?\s*$/.exec(
      String(timeText || ""),
    );
    if (!match) return null;
    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const seconds = match[3] ? parseInt(match[3], 10) : 0;
    if (match[4]) {
      const isPm = match[4].toLowerCase() === "pm";
      hours = (hours % 12) + (isPm ? 12 : 0);
    }
    return hours * 3600 + minutes * 60 + seconds;
  }

  /**
   * @param {number} totalSeconds
   * @returns {string} "HH:mm:ss", e.g. 3725 -> "01:02:05"
   */
  function formatDuration(totalSeconds) {
    const safeSeconds = Math.max(0, Math.round(totalSeconds));
    return (
      padTwoDigits(Math.floor(safeSeconds / 3600)) +
      ":" +
      padTwoDigits(Math.floor((safeSeconds % 3600) / 60)) +
      ":" +
      padTwoDigits(safeSeconds % 60)
    );
  }

  /**
   * The text stored in Check_In_Location / Check_Out_Location.
   * @param {{latitude:number, longitude:number, accuracyMetres:number}|null} gpsFix
   * @returns {string} "" when there is no GPS position
   */
  function describeLocationText(gpsFix) {
    if (!gpsFix) return "";
    const latitudeText = gpsFix.latitude.toFixed(6);
    const longitudeText = gpsFix.longitude.toFixed(6);
    return (
      latitudeText +
      ", " +
      longitudeText +
      " (accuracy " +
      Math.round(gpsFix.accuracyMetres) +
      " m)\n" +
      "https://www.google.com/maps?q=" +
      latitudeText +
      "," +
      longitudeText
    );
  }

  /** Writes one line to the console. */
  function logCall(message, details) {
    if (window.AppConfig.debug.logToConsole)
      console.log(
        "[Attendance API] " + message,
        details === undefined ? "" : details,
      );
  }

  /* ==========================================================================
   * 2. Reading
   * ========================================================================== */

  /**
   * Compares two Creator record IDs (64-bit numbers kept as text), oldest first.
   * @returns {number}
   */
  function compareRecordIds(firstId, secondId) {
    const first = String(firstId);
    const second = String(secondId);
    if (first.length !== second.length) return first.length - second.length;
    return first < second ? -1 : first > second ? 1 : 0;
  }

  /**
   * Checks if an error while reading today's attendance indicates no records were found.
   * In Zoho Creator API v2.1, querying a report by criteria returns 400 Bad Request with code 9280
   * when no records exist. Before the first check-in of the day, this is completely normal!
   * @param {*} error
   * @returns {boolean}
   */
  function isAttendanceNoRecordsError(error) {
    if (!error) return false;
    if (typeof isNoRecordsResponse === "function" && isNoRecordsResponse(error))
      return true;
    if (
      typeof window.CreatorApi?.isNoRecordsResponse === "function" &&
      window.CreatorApi.isNoRecordsResponse(error)
    )
      return true;

    const httpStatus = Number(error.status || error.statusCode);
    if (httpStatus === 400) return true;

    const rawText = [
      error.message,
      error.statusText,
      typeof error.responseText === "string" ? error.responseText : "",
      typeof error.response === "string" ? error.response : "",
      String(error),
    ]
      .join(" ")
      .toLowerCase();

    return (
      rawText.includes("no records found") ||
      rawText.includes("no record found") ||
      rawText.includes("no matching records") ||
      rawText.includes("9280") ||
      rawText.includes("3100") ||
      rawText.includes("400")
    );
  }

  /**
   * Reads today's Attendance_Sheet records of one employee, oldest first.
   * If Creator returns 400 or no records found (code 9280), it means the employee
   * has not checked in yet today. It returns [] so the user CAN check in!
   * @param {string} employeeRecordId
   * @returns {Promise<Object[]>} empty list when nobody has checked in yet
   */
  async function fetchTodayRecords(employeeRecordId) {
    try {
      const records = await readRecords({
        reportName: creator.reports.attendance,
        criteria:
          "(" +
          attendanceFields.employee +
          " == " +
          employeeRecordId +
          " && " +
          attendanceFields.date +
          ' == "' +
          formatDate(new Date()) +
          '")',
        fieldLinkNames: Object.values(attendanceFields),
      });
      const safeRecords = Array.isArray(records) ? records : [];
      logCall("Read today's records: " + safeRecords.length);
      return safeRecords.sort((first, second) =>
        compareRecordIds(first.ID, second.ID),
      );
    } catch (error) {
      logCall(
        "fetchTodayRecords encountered: " +
          (error ? error.message || JSON.stringify(error) : ""),
      );
      if (isAttendanceNoRecordsError(error)) {
        logCall(
          "No attendance records found for today (or 400 response). Returning [] to allow Check-In.",
        );
        return [];
      }
      throw error;
    }
  }

  /* ==========================================================================
   * 3. Saving
   * ========================================================================== */

  /**
   * CHECK IN: adds a new session record to Attendance_Sheet.
   * @param {Object} input
   * @param {string} input.employeeRecordId
   * @param {{latitude:number, longitude:number, accuracyMetres:number}|null} input.gpsFix
   * @param {string} [input.note]  reason given by Hybrid staff outside the office; saved to Check_in_Notes ("" = none)
   * @returns {Promise<string>} ID of the new record
   */
  async function saveCheckIn({ employeeRecordId, gpsFix, note }) {
    const now = new Date();
    const recordData = {};
    recordData[attendanceFields.employee] = employeeRecordId;
    recordData[attendanceFields.date] = formatDate(now);
    recordData[attendanceFields.checkInTime] = formatTime(now);
    recordData[attendanceFields.status] = attendanceStatus.checkIn;
    if (gpsFix)
      recordData[attendanceFields.checkInLocation] =
        describeLocationText(gpsFix);
    if (note && attendanceFields.checkInNotes)
      recordData[attendanceFields.checkInNotes] = note;

    logCall("addRecords -> " + creator.forms.attendance, recordData);
    let response;
    try {
      response = await ZOHO.CREATOR.DATA.addRecords({
        app_name: getAppLinkName(),
        form_name: creator.forms.attendance,
        payload: { data: recordData },
      });
    } catch (error) {
      throw new Error("Check-in could not be saved: " + describeError(error));
    }
    logCall("addRecords response", response);
    assertSuccess(response, "Save check-in");
    return response.data && response.data.ID ? String(response.data.ID) : "";
  }

  /**
   * CHECK OUT: closes the open session record (same record, updated).
   * Working hours = check-out time minus the check-in time stored on that record.
   *
   * @param {Object} input
   * @param {Object} input.openRecord   the Attendance_Sheet record being closed
   * @param {{latitude:number, longitude:number, accuracyMetres:number}|null} input.gpsFix
   * @param {string} [input.note]  reason given by Hybrid staff outside the office; saved to Check_Out_Notes
   * @returns {Promise<string>} ID of the updated record
   */
  async function saveCheckOut({ openRecord, gpsFix, note }) {
    const now = new Date();
    const recordData = {};
    recordData[attendanceFields.checkOutTime] = formatTime(now);
    recordData[attendanceFields.status] = attendanceStatus.checkOut;
    if (gpsFix)
      recordData[attendanceFields.checkOutLocation] =
        describeLocationText(gpsFix);
    if (note && attendanceFields.checkOutNotes)
      recordData[attendanceFields.checkOutNotes] = note;

    const checkInSeconds = parseSecondsSinceMidnight(
      window.CreatorApi.lookupDisplayText(
        openRecord[attendanceFields.checkInTime],
      ),
    );
    const nowSeconds =
      now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    if (checkInSeconds !== null && nowSeconds >= checkInSeconds) {
      const workedText = formatDuration(nowSeconds - checkInSeconds);
      recordData[attendanceFields.workingHours] = workedText;
      if (attendanceFields.totalHours)
        recordData[attendanceFields.totalHours] = workedText;
    }

    logCall(
      "updateRecordById -> " +
        creator.reports.attendance +
        " #" +
        openRecord.ID,
      recordData,
    );
    let response;
    try {
      response = await ZOHO.CREATOR.DATA.updateRecordById({
        app_name: getAppLinkName(),
        report_name: creator.reports.attendance,
        id: openRecord.ID,
        payload: { data: recordData },
      });
    } catch (error) {
      throw new Error("Check-out could not be saved: " + describeError(error));
    }
    logCall("updateRecordById response", response);
    assertSuccess(response, "Save check-out");
    return String(openRecord.ID);
  }

  /**
   * Attaches the photo to the Attendance_Sheet record (Image field).
   * @param {Object} input
   * @param {"checkIn"|"checkOut"} input.punchType
   * @param {string} input.recordId
   * @param {File} input.photoFile
   * @returns {Promise<Object>}
   */
  async function uploadPhoto({ punchType, recordId, photoFile }) {
    const imageFieldName =
      punchType === "checkIn"
        ? attendanceFields.checkInImage
        : attendanceFields.checkOutImage;
    if (!imageFieldName || !recordId)
      throw new Error("Photo field name or record ID is missing.");

    logCall(
      "uploadFile -> " + imageFieldName + " of #" + recordId,
      photoFile && photoFile.size + " bytes",
    );
    const response = await ZOHO.CREATOR.FILE.uploadFile({
      app_name: getAppLinkName(),
      report_name: creator.reports.attendance,
      id: recordId,
      field_name: imageFieldName,
      file: photoFile,
    });
    logCall("uploadFile response", response);
    return assertSuccess(response, "Upload photo");
  }

  return Object.freeze({
    fetchTodayRecords,
    saveCheckIn,
    saveCheckOut,
    uploadPhoto,
    describeLocationText,
  });
})();
