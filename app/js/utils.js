/**
 * ============================================================================
 *  utils.js  -  small helpers shared by every module
 * ============================================================================
 *  byId()            short DOM lookup
 *  formatTemplate()  fills {placeholders} inside the sentences of config.js
 *  formatDistance()  450 -> "450 m",  1200 -> "1.2 km"
 *  debugGroup()      grouped console output, switched on/off in config.js
 *  debugWarn()       console warning, switched on/off in config.js
 *
 *  This file does not call Creator and does not change the screen.
 * ============================================================================
 */
window.AppUtils = (function () {
  "use strict";

  /**
   * Finds an element by its id.
   * @param {string} elementId
   * @returns {HTMLElement|null}
   */
  const byId = (elementId) => document.getElementById(elementId);

  /**
   * Replaces every {placeholder} in a sentence with the matching value.
   * A placeholder without a value becomes an empty string.
   * @param {string} template           e.g. "Get within {radius} of {office}"
   * @param {Object<string, *>} placeholderValues
   * @returns {string}
   */
  function formatTemplate(template, placeholderValues) {
    return String(template == null ? "" : template).replace(
      /\{(\w+)\}/g,
      (placeholder, placeholderName) =>
        placeholderValues && placeholderValues[placeholderName] != null
          ? placeholderValues[placeholderName]
          : "",
    );
  }

  /**
   * Turns a distance in metres into text a person can read.
   * @param {number|null} metres
   * @returns {string} "450 m", "1.2 km", or "—" when there is no value
   */
  function formatDistance(metres) {
    if (metres == null || Number.isNaN(metres)) return "—";
    if (metres >= 1000) return (metres / 1000).toFixed(1) + " km";
    return Math.round(metres) + " m";
  }

  /** @returns {boolean} true when config.js asks for console output */
  function isConsoleLoggingOn() {
    return Boolean(window.AppConfig && window.AppConfig.debug.logToConsole);
  }

  /**
   * Writes a titled group of "label : value" lines to the console.
   * @param {string} title
   * @param {string} colour   any CSS colour, used for the title
   * @param {Array<[string, *]>} rows  [label, value] pairs
   */
  function debugGroup(title, colour, rows) {
    if (!isConsoleLoggingOn()) return;
    console.group("%c" + title, "color:" + colour + ";font-weight:bold");
    rows.forEach(([label, value]) => console.log(label.padEnd(16) + ":", value));
    console.groupEnd();
  }

  /**
   * Writes a warning to the console.
   * @param {string} message
   */
  function debugWarn(message) {
    if (isConsoleLoggingOn()) console.warn(message);
  }

  return Object.freeze({ byId, formatTemplate, formatDistance, debugGroup, debugWarn });
})();
