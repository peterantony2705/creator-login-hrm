/**
 * ============================================================================
 *  config.js  -  EVERY SETTING OF THE ATTENDANCE WIDGET LIVES IN THIS FILE
 * ============================================================================
 *  Change Creator link names, rules, texts and colours here and nowhere else.
 *  No other file contains a link name, a threshold or a user-facing sentence.
 *
 *  Sections
 *     1. app               Widget identity
 *     2. pageParameters    Values the Creator page passes to the widget
 *     3. creator           Reports and forms the widget reads / writes
 *     4. fieldNames        Link names of the fields on those forms
 *     5. attendanceStatus  Status values stored on an attendance record
 *     6. staffRules        Which employee types are geo-fenced
 *     7. geoFence          Radius, GPS accuracy and timing rules
 *     8. photo             Photo capture rules
 *     9. ui                Theme colours and optional screen sections
 *    10. debug             Console logging
 *    11. text              Every sentence shown to the user
 *
 *  Placeholders such as {office} inside texts are filled in at run time.
 *  Full explanation of each setting: see README.md, section "Configuration".
 * ============================================================================
 */
window.AppConfig = {
  /* ==========================================================================
   * 1. APP
   * ========================================================================== */
  app: {
    // Link name of the Creator application. "" = the app the widget runs in.
    appLinkName: "",
    // Small label shown in the top-right corner of the header.
    headerLabel: "Attendance Terminal",
  },

  /* ==========================================================================
   * 2. PAGE PARAMETERS
   *    The Creator page that holds the widget can pass values, e.g.
   *       #Page:Attendance?email=a@b.com&location=Chennai HQ
   *    names   : the parameter names the widget looks for (case-insensitive)
   *    trusted : whether the widget may use that parameter at all
   *
   *    SECURITY: a parameter can be edited by whoever opens the page, so
   *    radiusOverride is switched off. The radius always comes from the
   *    Add_Location record, not from the URL.
   * ========================================================================== */
  pageParameters: {
    names: {
      employeeEmail: "email",
      locationName: "location",
      radiusOverride: "radius",
      debugPanel: "debug", // add &debug=1 to show the on-screen debug panel
    },
    trusted: {
      employeeEmail: true,
      locationName: true,
      radiusOverride: false,
      debugPanel: true,
    },
  },

  /* ==========================================================================
   * 3. CREATOR OBJECTS
   * ========================================================================== */
  creator: {
    reports: {
      employees: "Employee_Report", // report on form Employee
      attendance: "Attendance_Sheet_Report", // report on form Attendance_Sheet
      locations: "All_Locations", // report on form Add_Location
    },
    forms: {
      attendance: "Attendance_Sheet", // every check-in adds a record here; check-out updates it
      location: "Add_Location", // maintained by admins; the widget only reads it
    },
    // Rows requested per read. Creator accepts 200, 500 or 1000.
    maxRecordsPerRead: 200,
    // true  = ask Creator only for the fields listed in fieldNames (recommended:
    //         works whatever columns the report shows, and transfers less data).
    // false = use the report's own quick-view columns instead.
    readOnlyNeededFields: true,
  },

  /* ==========================================================================
   * 4. FIELD LINK NAMES  (exactly as written in the Creator form definition)
   * ========================================================================== */
  fieldNames: {
    // Form: Employee
    employee: {
      email: "Email_address",
      firstName: "First_Name",
      lastName: "Last_Name",
      preferredName: "Preferred_Name",
      employeeCode: "Employee_ID",
      designation: "Designation",
      department: "Department",
      assignedLocation: "Location", // picklist -> Add_Location
      employeeType: "Employee_Type", // "Office-Based" / "Field-Based" / Hybrid
    },
    // Form: Attendance_Sheet
    attendance: {
      employee: "Employee",
      date: "Date_field",
      status: "Status",
      checkInTime: "Check_In_Time",
      checkOutTime: "Check_Out_Time",
      workingHours: "Working_Hours", // text "HH:mm:ss"
      totalHours: "Total_Hours", // time field; "" = do not send
      checkInImage: "Check_in_Image", // Image field
      checkInLocation: "Check_In_Location", // multi-line text: "lat, lng (accuracy) + map link"
      checkOutImage: "Check_Out_Image1", // Image field
      checkOutLocation: "Check_Out_Location", // multi-line text
      checkInNotes: "Check_in_Notes", // multi-line text: Hybrid staff note at check-in (outside the office area)
      checkOutNotes: "Check_Out_Notes", // multi-line text: Hybrid staff note at check-out (outside the office area)
    },
    // Form: Add_Location
    location: {
      name: "Location_Name",
      latitude: "Location_Latitude", // plain text field filled by the admin (decimal degrees)
      longitude: "Location_Longitude", // plain text field filled by the admin (decimal degrees)
      radius: "Radius", // decimal
      radiusUnit: "Radius_Type", // picklist: "Metter" / "KM"
    },
  },

  /* ==========================================================================
   * 5. ATTENDANCE STATUS VALUES
   * ========================================================================== */
  attendanceStatus: {
    checkIn: "Check In",
    checkOut: "Check Out",
  },

  /* ==========================================================================
   * 5b. VALUE FORMATS SENT TO ATTENDANCE_SHEET
   *     date : tokens dd, MMM, yyyy      time : tokens HH (24 h), hh (12 h), mm, ss, a (AM/PM)
   *     If Creator rejects a time, change "time" here (e.g. "hh:mm:ss a").
   * ========================================================================== */
  attendanceFormats: {
    date: "dd-MMM-yyyy",
    time: "HH:mm:ss",
  },

  /* ==========================================================================
   * 6. STAFF RULES
   *    Decides which employees are geo-fenced, based on Employee_Type.
   *
   *    INSIDE_OFFICE_RADIUS : may check in / out only inside the radius of the
   *                           location assigned to the employee.
   *    ANYWHERE             : may check in / out from any place. The location
   *                           is still recorded.
   * ========================================================================== */
  staffRules: {
    officeBasedTypes: ["Office-Based"], // -> INSIDE_OFFICE_RADIUS
    fieldBasedTypes: ["Field-Based"], // -> ANYWHERE
    // Inside the office radius: normal punch. Outside it: a note (note.minLength to note.maxLength
    // characters) is asked first, then the photo, and the note is saved in the Notes field.
    hybridTypes: ["Hybrid"], // -> HYBRID
    // Rule used when Employee_Type is empty or not listed above.
    // "INSIDE_OFFICE_RADIUS" is the safe choice.
    unknownTypeRule: "INSIDE_OFFICE_RADIUS",
    // true  = field staff must still share a GPS position (no accuracy or
    //         distance limit, but check-in is blocked if the position cannot be read).
    // false = field staff can check in even when no position is available.
    fieldStaffMustShareLocation: true,
  },

  /* ==========================================================================
   * 7. GEO-FENCE
   *    Applies to INSIDE_OFFICE_RADIUS staff only.
   * ========================================================================== */
  geoFence: {
    // Used when a location has no Radius.
    defaultRadiusMetres: 500,
    // Unit assumed when a location row has no Radius_Type: "metres" or "kilometres".
    fallbackRadiusUnit: "metres",
    // Radius_Type values that mean kilometres. Anything else is read as metres.
    kilometreUnitValues: ["KM", "Kilometer", "Kilometers", "Kms"],
    // GPS positions less accurate than this (error radius, metres) are refused.
    // 100 is too strict indoors; 300 is a safe real-world default.
    maxGpsErrorMetres: 300,
    // true = allow when (distance - GPS error) <= radius. Gives borderline cases the benefit of the doubt.
    subtractGpsErrorFromDistance: false,
    // Same idea for Hybrid staff. true = the note is asked only when (distance - GPS error) is still
    // outside the radius, so normal GPS drift inside the office never triggers it.
    hybridSubtractGpsErrorFromDistance: true,
    // How long the browser may take to return a position.
    gpsTimeoutMs: 15000,
    // true = keep tracking while the page is open; false = read the position once.
    keepWatchingPosition: true,
    // true = block when the employee's location has no valid coordinates.
    blockWhenLocationMissing: true,
  },

  /* ==========================================================================
   * 8. PHOTO
   * ========================================================================== */
  photo: {
    requiredOnCheckIn: true,
    requiredOnCheckOut: true,
    longestSidePixels: 800, // the photo is shrunk to this size before upload
    jpegQuality: 0.72, // 0 (smallest) to 1 (best)
    stampDateTime: true, // print date and time on the photo
  },

  /* ==========================================================================
   * 8b. NOTE  (Hybrid staff punching outside the office area)
   * ========================================================================== */
  note: {
    minLength: 15,
    maxLength: 500,
  },

  /* ==========================================================================
   * 8c. APPLY LEAVE BUTTON  (bottom of the page, only redirects)
   *     The super-admin test uses the Creator LOGIN email, never a page parameter.
   * ========================================================================== */
  leave: {
    enabled: true,
    regularUrl:
      "https://hr.babyisland.co/babyisland/attendance#Report:All_Leaves",
    superAdminUrl:
      "https://creatorapp.zoho.in/babyisland/attendance#Report:All_Leaves",
    superAdminEmails: ["babyisland.dsmm@gmail.com"],
    // "same" = replace the current page, "new" = open a new tab.
    openIn: "same",
  },

  /* ==========================================================================
   * 9. UI
   * ========================================================================== */
  ui: {
    clockRefreshMs: 1000,
    toastDurationMs: 4500,
    showTodaySummary: false, // sessions / worked / distance tiles
    showTodayTimeline: false, // list of today's check-in / check-out pairs
    // Applied as CSS variables (camelCase -> --kebab-case).
    theme: {
      navy: "#10192b",
      navyDeep: "#0a1120",
      accent: "#c8973f",
      accentSoft: "#e4c581",
      checkInColor: "#1f9d6b",
      checkInDark: "#157a53",
      checkOutColor: "#d1543a",
      checkOutDark: "#a63c27",
      warning: "#d99a1e",
    },
  },

  /* ==========================================================================
   * 10. DEBUG
   * ========================================================================== */
  debug: {
    // true = write what the widget decided to the browser console.
    // Set to false once the widget is live.
    logToConsole: true,
  },

  /* ==========================================================================
   * 11. TEXT  (every sentence the user can see)
   * ========================================================================== */
  text: {
    greeting: {
      morning: "Good morning",
      afternoon: "Good afternoon",
      evening: "Good evening",
    },
    loadFailedTitle: "Could not load",
    bootFailure: {
      title: "Widget files missing",
      message:
        "These files did not load: {files}. Check that every file of the widget zip was uploaded, then reload.",
    },
    employeeNotFound: {
      title: "No employee record found",
      message:
        "No row in {report} has the email {email} in {field} (email taken from the {source}). " +
        "Check the email on the Employee record, that the report is not filtered, and that your role can view it.",
    },
    emailSourceLabel: {
      pageParameter: "page parameter",
      loginUser: "Creator login",
    },
    chip: {
      fieldStaffName: "Field staff",
      fieldStaffRadius: "any location",
    },
    punchButton: { checkIn: "Check In", checkOut: "Check Out" },
    punchVerb: { checkIn: "check in", checkOut: "check out" },
    statusCard: {
      notCheckedIn: "Not checked in yet",
      notCheckedInDetail: "today",
      checkedIn: "Checked in at {time}",
      lastCheckedOut: "Last checked out at {time}",
      sessionNumber: "Session #{number}",
    },
    todayTimeline: {
      empty: "No sessions yet today.",
      inProgress: "In progress",
    },
    // Card shown under the status line. {office} {report} {accuracy} {distance} {radius} {overBy}
    geoCard: {
      locating: {
        title: "Finding your location…",
        message: "Allow location access if your browser asks.",
      },
      insideFence: {
        title: "You’re at {office}",
        message: "You are within the office area.",
      },
      outsideFence: {
        title: "Outside office area",
        message: "You are {overBy} outside the allowed area.",
      },
      poorAccuracy: {
        title: "Weak GPS signal",
        message: "GPS accuracy is ±{accuracy}. Move to an open area and retry.",
      },
      noLocationConfigured: {
        title: "Office not configured",
        message:
          "No coordinates found for “{office}” in {report}. Contact HR/Admin.",
      },
      unrestricted: {
        title: "Field check-in",
        message:
          "No location restriction applies to you. Your location is recorded with every check-in and check-out.",
      },
      hybridOutside: {
        title: "Outside office area",
        message:
          "You are {overBy} outside {office}. You can still {action}, but a note is required.",
      },
      permissionDenied: {
        title: "Location blocked",
        message:
          "Allow location for this site in your browser, then tap Retry.",
      },
      positionUnavailable: {
        title: "Location unavailable",
        message: "Turn on GPS / Wi-Fi and tap Retry.",
      },
      timedOut: {
        title: "Location timed out",
        message: "Move near a window or open area and tap Retry.",
      },
      notSupported: {
        title: "Location not supported",
        message: "This browser cannot read your location.",
      },
      unknown: {
        title: "Location error",
        message: "Unable to read your location.",
      },
    },
    // Line under the big button. {action} {office} {radius}
    punchHint: {
      ready: "You’re all set",
      readyUnrestricted: "Ready. Your photo and location will be recorded",
      readyWithoutLocation:
        "You can {action}, but your location could not be recorded",
      waitingForLocation: "Waiting for your location…",
      outsideFence: "Get within {radius} of {office} to {action}",
      poorAccuracy: "Waiting for a stronger GPS signal…",
      noLocationConfigured: "Office location is not set up",
      locationNeeded: "Location access is needed to {action}",
      working: "Working…",
      hybridOutside: "Outside {office}: a note is required to {action}",
    },
    notes: {
      defaultRadiusUsed:
        "Radius is not set for “{office}”, so the default {radius} is used. Ask HR/Admin to fill Radius in Add_Location.",
    },
    toast: {
      checkedIn: "Checked in successfully",
      checkedOut: "Checked out successfully",
      photoUploadFailed: "Saved, but the photo could not be uploaded. Tell HR.",
      photoCancelled: "Photo not taken, so nothing was saved.",
      noteCancelled: "Note not added, so nothing was saved.",
      saving: "Saving to Attendance…",
    },
    note: {
      titleDefault: "Add a note",
      titleCheckIn: "Note for Check In",
      titleCheckOut: "Note for Check Out",
      intro:
        "You are outside {office}. Write a short note on where you are and why, then continue to take your photo.",
      placeholder: "Write your note here…",
      helpTooShort: "Write at least {min} characters ({remaining} more to go).",
      helpOk: "Looks good. Tap Continue to take your photo.",
      counter: "{count} / {max}",
      continueButton: "Continue",
      cancelButton: "Cancel",
    },
    leaveButton: { label: "Apply Leave" },
    camera: {
      titleDefault: "Take a photo",
      titleCheckIn: "Photo for Check In",
      titleCheckOut: "Photo for Check Out",
      permissionBlocked:
        "Camera access is blocked. You can allow it for this site, or use your phone camera below.",
      liveCameraUnavailable:
        "Live camera is not available here. Use your phone camera below.",
      notAnImage: "That file is not a valid image.",
      imageCreationFailed: "Could not create the image.",
    },
  },
};
