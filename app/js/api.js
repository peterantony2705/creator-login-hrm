/**
 * ============================================================================
 *  api.js  -  Creator start-up, page parameters, Employee and Add_Location reads
 *  (the Attendance module has its own file: attendance-api.js)
 * ============================================================================
 *  Public API (window.CreatorApi)
 *    initialise()                  connect to Creator, read login user and page parameters
 *    getEmployeeIdentity()         which email is being used, and where it came from
 *    getPageParameter()            read one trusted page parameter
 *    fetchEmployee()               the Employee record of the person using the widget
 *    resolveAssignedLocation()     the Add_Location record that applies to the employee
 *    readRecords()                 shared report reader (also used by attendance-api.js)
 *    getAppLinkName()              link name of the running application
 *    getLoginEmail()               email of the Creator login user (not changeable from the URL)
 *    openUrlInParentWindow()       redirect the Creator page that holds the widget
 *    assertSuccess()               throws unless Creator answered code 3000
 *    describeError()               turn any error into readable text
 *    lookupDisplayText()           text of a field that may be a lookup object
 *
 *  Zoho JS API v2 calls used (checked against Zoho's documentation)
 *    ZOHO.CREATOR.UTIL.getInitParams()   -> { loginUser, appLinkName, ... }
 *    ZOHO.CREATOR.UTIL.getQueryParams()  -> { key: value } of the page holding the widget
 *    ZOHO.CREATOR.DATA.getRecords()      -> { code: 3000, data: [ ... ] }
 *  JS API v2 has no init() call. If Zoho changes a call, only this file needs editing.
 *
 *  Data shapes
 *  @typedef {Object} OfficeLocation
 *  @property {string} recordId
 *  @property {string} name
 *  @property {number} latitude              NaN when the admin has not filled it
 *  @property {number} longitude             NaN when the admin has not filled it
 *  @property {*}      latitudeAsEntered     raw latitude text (for the debug panel: shows typing mistakes)
 *  @property {*}      longitudeAsEntered    raw longitude text (for the debug panel)
 *  @property {number} radiusMetres          NaN when not filled; kilometres already converted
 *  @property {*}      radiusAsEntered       raw Radius value (for the debug panel)
 *  @property {string} radiusUnitAsEntered   raw Radius_Type value (for the debug panel)
 * ============================================================================
 */
window.CreatorApi = (function () {
  "use strict";

  const { creator, fieldNames, geoFence, pageParameters } = window.AppConfig;
  const { debugGroup, debugWarn } = window.AppUtils;

  /** What we learn when the widget starts. */
  const session = {
    appLinkName: window.AppConfig.app.appLinkName || "",
    loginEmail: "",
    pageParameterValues: {},
  };

  /** Creator status codes that mean "nothing matched" rather than "something failed". */
  const NO_RECORDS_CODES = [3100, 9280];
  const SUCCESS_CODE = 3000;

  /* ==========================================================================
   * Small helpers
   * ========================================================================== */

  /**
   * Turns whatever the Zoho SDK threw (often a plain object or XHR) into readable text.
   * @param {*} error
   * @returns {string}
   */
  function describeError(error) {
    if (!error) return "Unknown error";
    if (typeof error === "string") return error;

    // Check responseText, response, or responseJSON whether string or object
    const bodySource =
      error.responseText || error.response || error.responseJSON;
    let parsedBody = null;
    if (typeof bodySource === "string") {
      try {
        parsedBody = JSON.parse(bodySource);
      } catch (parseFailure) {
        /* not JSON string */
      }
    } else if (typeof bodySource === "object" && bodySource !== null) {
      parsedBody = bodySource;
    }

    if (parsedBody && parsedBody.message) {
      return (
        parsedBody.message +
        (parsedBody.code ? " (code " + parsedBody.code + ")" : "")
      );
    }
    if (error.message && error.code)
      return error.message + " (code " + error.code + ")";
    if (error.message) return error.message;
    try {
      return JSON.stringify(error);
    } catch (stringifyFailure) {
      return String(error);
    }
  }

  /**
   * Checks if a string contains common "no records" text or status codes.
   * @param {string} text
   * @returns {boolean}
   */
  function isNoRecordsText(text) {
    if (!text || typeof text !== "string") return false;
    const lower = text.toLowerCase();
    return (
      lower.includes("no records found") ||
      lower.includes("no record found") ||
      lower.includes("no matching records") ||
      lower.includes("no data found") ||
      lower.includes("9280") ||
      lower.includes("3100")
    );
  }

  /**
   * True when a response or error only says "no records matched".
   * In Zoho Creator API v2.1, reading a report with criteria that has 0 matching records
   * returns HTTP status 400 Bad Request with code 9280 or message "No records found".
   * This helper catches that in all formats (plain object, raw XHR, Error, or parsed JSON).
   * @param {*} responseOrError
   * @returns {boolean}
   */
  function isNoRecordsResponse(responseOrError) {
    if (!responseOrError) return false;

    // 1. Direct code properties (number or string)
    const codeCandidates = [
      responseOrError.code,
      responseOrError.error && responseOrError.error.code,
      responseOrError.data && responseOrError.data.code,
      responseOrError.responseJSON && responseOrError.responseJSON.code,
    ];
    for (const c of codeCandidates) {
      const num = Number(c);
      if (num === 3100 || num === 9280) return true;
    }

    // 2. Parse responseText / response / responseJSON (string or object)
    let parsedBody = null;
    const bodySource =
      responseOrError.responseText ||
      responseOrError.response ||
      responseOrError.responseJSON;
    if (typeof bodySource === "string") {
      try {
        parsedBody = JSON.parse(bodySource);
      } catch (parseFailure) {
        /* not JSON string */
      }
    } else if (typeof bodySource === "object" && bodySource !== null) {
      parsedBody = bodySource;
    }

    if (parsedBody) {
      const parsedCode = Number(
        parsedBody.code || (parsedBody.error && parsedBody.error.code),
      );
      if (parsedCode === 3100 || parsedCode === 9280) return true;
      if (parsedBody.message && isNoRecordsText(parsedBody.message))
        return true;
    }

    // 3. String representation check
    const textToCheck = [
      responseOrError.message,
      responseOrError.statusText,
      typeof responseOrError.responseText === "string"
        ? responseOrError.responseText
        : "",
      typeof responseOrError.response === "string"
        ? responseOrError.response
        : "",
      typeof responseOrError === "string" ? responseOrError : "",
    ].join(" ");

    if (isNoRecordsText(textToCheck)) return true;

    // 4. HTTP 400 with criteria in Zoho Creator means 0 matching records
    const httpStatus = Number(
      responseOrError.status || responseOrError.statusCode,
    );
    if (
      httpStatus === 400 &&
      (textToCheck.includes("9280") || isNoRecordsText(textToCheck))
    ) {
      return true;
    }

    return false;
  }

  /**
   * Throws unless Creator answered with the success code.
   * @param {Object} response
   * @param {string} actionDescription  used in the error text, e.g. "Save check-in"
   * @returns {Object} the same response
   */
  function assertSuccess(response, actionDescription) {
    if (
      response &&
      (response.code === SUCCESS_CODE || response.code === undefined)
    )
      return response;
    throw new Error(actionDescription + " failed: " + describeError(response));
  }

  /** @returns {string} email of the logged-in Creator user ("" before initialise() has finished) */
  function getLoginEmail() {
    return String(session.loginEmail || "").trim();
  }

  /**
   * Sends the person to another address. The widget sits in a frame, so Creator's own
   * navigateParentURL() is used; plain window.open() is the fallback.
   * @param {string} url
   * @param {"same"|"new"} openIn
   */
  function openUrlInParentWindow(url, openIn) {
    const target = openIn === "new" ? "new" : "same";
    try {
      if (
        typeof ZOHO !== "undefined" &&
        ZOHO.CREATOR &&
        ZOHO.CREATOR.UTIL &&
        ZOHO.CREATOR.UTIL.navigateParentURL
      ) {
        ZOHO.CREATOR.UTIL.navigateParentURL({
          action: "open",
          url: url,
          window: target,
        });
        return;
      }
    } catch (navigationError) {
      debugWarn(
        "navigateParentURL() failed: " + describeError(navigationError),
      );
    }
    window.open(url, target === "new" ? "_blank" : "_top");
  }

  /** @returns {string} link name of the Creator application the widget runs in */
  function getAppLinkName() {
    return session.appLinkName;
  }

  /**
   * Returns the text of a field value. Lookup / picklist values arrive as
   * { ID, display_value }, plain fields as strings.
   * @param {*} fieldValue
   * @returns {string}
   */
  function lookupDisplayText(fieldValue) {
    if (fieldValue == null) return "";
    if (typeof fieldValue === "object")
      return fieldValue.display_value || fieldValue.zc_display_value || "";
    return String(fieldValue);
  }

  /**
   * Refuses text that could break out of a Creator criteria string.
   * @param {string} text
   * @returns {string} the same text
   */
  function assertSafeForCriteria(text) {
    if (/["\\]/.test(text))
      throw new Error(
        'The value "' + text + '" contains characters that are not allowed.',
      );
    return text;
  }

  /* ==========================================================================
   * Reading records
   * ========================================================================== */

  /**
   * Reads records from a Creator report. "No records" returns an empty list.
   * @param {Object} request
   * @param {string} request.reportName
   * @param {string} [request.criteria]         Creator criteria, e.g. (Email == "a@b.com")
   * @param {string[]} [request.fieldLinkNames] fields to fetch (see creator.readOnlyNeededFields)
   * @returns {Promise<Object[]>}
   */
  async function readRecords({
    reportName,
    criteria = "",
    fieldLinkNames = null,
  }) {
    const sdkRequest = {
      app_name: session.appLinkName,
      report_name: reportName,
      max_records: creator.maxRecordsPerRead,
    };
    if (criteria) sdkRequest.criteria = criteria;
    if (creator.readOnlyNeededFields && fieldLinkNames) {
      sdkRequest.field_config = "custom";
      sdkRequest.fields = fieldLinkNames.join(",");
    }

    let response;
    try {
      response = await ZOHO.CREATOR.DATA.getRecords(sdkRequest);
    } catch (error) {
      if (isNoRecordsResponse(error)) return [];
      throw new Error(
        "Read " + reportName + " failed: " + describeError(error),
      );
    }
    if (isNoRecordsResponse(response)) return [];
    return assertSuccess(response, "Read " + reportName).data || [];
  }

  /* ==========================================================================
   * Start-up and page parameters
   * ========================================================================== */

  /**
   * Collects the parameters of the Creator page that holds the widget.
   * Also reads the widget's own URL, which only matters when widget.html is opened
   * directly in a browser for local testing.
   * @returns {Promise<Object<string,string>>}
   */
  async function readPageParameters() {
    const collectedValues = {};
    const addMissingValues = (source) => {
      if (!source || typeof source !== "object") return;
      Object.keys(source).forEach((key) => {
        if (!(key in collectedValues)) collectedValues[key] = source[key];
      });
    };

    try {
      addMissingValues(await ZOHO.CREATOR.UTIL.getQueryParams());
    } catch (error) {
      debugWarn("getQueryParams() failed: " + describeError(error));
    }
    try {
      new URLSearchParams(window.location.search).forEach((value, key) => {
        if (!(key in collectedValues)) collectedValues[key] = value;
      });
    } catch (error) {
      /* URLSearchParams unavailable: ignore */
    }
    return collectedValues;
  }

  /**
   * Connects to Creator. Must finish before any other call.
   * @returns {Promise<void>}
   */
  async function initialise() {
    if (typeof ZOHO === "undefined" || !ZOHO.CREATOR) {
      throw new Error(
        "Zoho widget SDK did not load. Check the script link in widget.html and the widget's CSP settings.",
      );
    }
    const initParams = await ZOHO.CREATOR.UTIL.getInitParams();
    session.loginEmail = initParams.loginUser;
    if (!session.appLinkName) session.appLinkName = initParams.appLinkName;
    session.pageParameterValues = await readPageParameters();
  }

  /**
   * Reads one page parameter, but only when config.js trusts it.
   * @param {string} logicalName  a key of pageParameters.names, e.g. "locationName"
   * @returns {string} "" when absent or not trusted
   */
  function getPageParameter(logicalName) {
    if (!pageParameters.trusted[logicalName]) return "";
    const wantedName = String(
      pageParameters.names[logicalName] || logicalName,
    ).toLowerCase();
    const matchingKey = Object.keys(session.pageParameterValues).find(
      (key) => key.toLowerCase() === wantedName,
    );
    if (matchingKey === undefined) return "";
    const value = session.pageParameterValues[matchingKey];
    return value == null ? "" : String(value).trim();
  }

  /**
   * Which email identifies the employee: the page parameter if given, otherwise the Creator login.
   * @returns {{email:string, source:"pageParameter"|"loginUser"}}
   */
  function getEmployeeIdentity() {
    const emailFromPage = getPageParameter("employeeEmail");
    return {
      email: (emailFromPage || session.loginEmail || "").trim(),
      source: emailFromPage ? "pageParameter" : "loginUser",
    };
  }

  /* ==========================================================================
   * Employee, location, attendance
   * ========================================================================== */

  /**
   * Finds the Employee record whose email matches the identity above.
   * Only the fields listed in config.js are requested.
   * @returns {Promise<Object|null>} null when no employee matches
   */
  async function fetchEmployee() {
    const email = assertSafeForCriteria(getEmployeeIdentity().email);
    const records = await readRecords({
      reportName: creator.reports.employees,
      criteria: "(" + fieldNames.employee.email + ' == "' + email + '")',
      fieldLinkNames: Object.values(fieldNames.employee),
    });
    return records[0] || null;
  }

  /**
   * Reads every row of Add_Location (through the All_Locations report).
   * Converts the radius to metres using Radius_Type.
   * @returns {Promise<OfficeLocation[]>}
   */
  async function fetchAllLocations() {
    const locationFields = fieldNames.location;
    const records = await readRecords({
      reportName: creator.reports.locations,
      fieldLinkNames: Object.values(locationFields),
    });

    return records.map((record) => {
      const radiusUnitText = lookupDisplayText(
        record[locationFields.radiusUnit],
      )
        .trim()
        .toLowerCase();
      const isKilometres = radiusUnitText
        ? geoFence.kilometreUnitValues.some(
            (unitValue) => unitValue.toLowerCase() === radiusUnitText,
          )
        : geoFence.fallbackRadiusUnit === "kilometres";
      const radiusAsEntered = record[locationFields.radius];

      return {
        recordId: record.ID,
        name: lookupDisplayText(record[locationFields.name]),
        latitude: parseFloat(record[locationFields.latitude]),
        longitude: parseFloat(record[locationFields.longitude]),
        latitudeAsEntered:
          record[locationFields.latitude] === undefined
            ? null
            : record[locationFields.latitude],
        longitudeAsEntered:
          record[locationFields.longitude] === undefined
            ? null
            : record[locationFields.longitude],
        radiusMetres: parseFloat(radiusAsEntered) * (isKilometres ? 1000 : 1),
        radiusAsEntered: radiusAsEntered === undefined ? null : radiusAsEntered,
        radiusUnitAsEntered: radiusUnitText || "(none)",
      };
    });
  }

  /**
   * Finds the Add_Location row that applies to the employee.
   * The "location" page parameter wins; otherwise the Location on the Employee record is used.
   * Matching is by record ID first, then by name (ignoring upper/lower case).
   *
   * @param {Object} employeeRecord
   * @returns {Promise<{location:OfficeLocation|null, requestedName:string, availableNames:string[]}>}
   */
  async function resolveAssignedLocation(employeeRecord) {
    const requestedValue =
      getPageParameter("locationName") ||
      employeeRecord[fieldNames.employee.assignedLocation];
    if (!requestedValue)
      return { location: null, requestedName: "", availableNames: [] };

    const requestedName = lookupDisplayText(requestedValue).trim();
    const requestedRecordId =
      typeof requestedValue === "object" ? requestedValue.ID : null;
    const allLocations = await fetchAllLocations();

    const matchesRequest = (candidate) =>
      (requestedRecordId &&
        String(candidate.recordId) === String(requestedRecordId)) ||
      (requestedName &&
        candidate.name.trim().toLowerCase() === requestedName.toLowerCase()) ||
      (requestedName && String(candidate.recordId) === requestedName);

    const matchedLocation = allLocations.find(matchesRequest) || null;

    debugGroup("OFFICE LOOKUP", "#1f9d6b", [
      [
        "Looking for",
        requestedName +
          (requestedRecordId
            ? " (ID " + requestedRecordId + ")"
            : " (by name)"),
      ],
      [
        "Rows in report",
        allLocations.length + " in " + creator.reports.locations,
      ],
      ...allLocations.map((candidate, index) => [
        "Row " + (index + 1),
        (matchesRequest(candidate) ? "MATCH  " : "       ") +
          candidate.name +
          " | lat=" +
          candidate.latitude +
          " lng=" +
          candidate.longitude +
          " | radius=" +
          (candidate.radiusMetres > 0
            ? candidate.radiusMetres + " m"
            : "NOT SET"),
      ]),
    ]);

    let location = matchedLocation ? Object.assign({}, matchedLocation) : null;
    const radiusOverrideMetres = parseFloat(getPageParameter("radiusOverride"));
    if (location && radiusOverrideMetres > 0)
      location.radiusMetres = radiusOverrideMetres; // only when config trusts it

    return {
      location,
      requestedName,
      availableNames: allLocations.map((candidate) => candidate.name),
    };
  }

  return Object.freeze({
    initialise,
    getEmployeeIdentity,
    getPageParameter,
    fetchEmployee,
    resolveAssignedLocation,
    readRecords,
    isNoRecordsResponse,
    getAppLinkName,
    getLoginEmail,
    openUrlInParentWindow,
    assertSuccess,
    describeError,
    lookupDisplayText,
  });
})();
