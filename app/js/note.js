/**
 * ============================================================================
 *  note.js  -  note dialog (Hybrid staff working outside the office area)
 * ============================================================================
 *  Public API (window.NoteCapture)
 *    open({ title, intro })  ->  Promise<string | null>
 *        string = the trimmed note (length between note.minLength and note.maxLength)
 *        null   = the person cancelled
 *
 *  Limits and sentences come from config.js (note, text.note).
 *  This file only handles the dialog. It never calls Creator.
 * ============================================================================
 */
window.NoteCapture = (function () {
  "use strict";

  const { note: noteRules, text: uiText } = window.AppConfig;
  const { byId, formatTemplate } = window.AppUtils;

  /** Resolves the promise returned by open(). */
  let resolveOpenRequest = null;

  /** Redraws the counter, the help line and the Continue button. */
  function refreshDialog() {
    const noteInput = byId("noteInput");
    const trimmedLength = noteInput.value.trim().length;
    const isValid =
      trimmedLength >= noteRules.minLength &&
      trimmedLength <= noteRules.maxLength;

    byId("noteCounter").textContent = formatTemplate(uiText.note.counter, {
      count: noteInput.value.length,
      max: noteRules.maxLength,
    });
    byId("noteHelp").textContent = isValid
      ? uiText.note.helpOk
      : formatTemplate(uiText.note.helpTooShort, {
          min: noteRules.minLength,
          remaining: Math.max(0, noteRules.minLength - trimmedLength),
        });
    byId("noteContinueButton").disabled = !isValid;
  }

  /**
   * Closes the dialog and hands the result to whoever called open().
   * @param {string|null} result
   */
  function closeDialog(result) {
    byId("noteModal").hidden = true;
    const resolvePending = resolveOpenRequest;
    resolveOpenRequest = null;
    if (resolvePending) resolvePending(result);
  }

  /**
   * Opens the dialog and waits for a valid note or a cancel.
   * @param {{title?:string, intro?:string}} [options]
   * @returns {Promise<string|null>}
   */
  function open(options) {
    const { title, intro } = options || {};
    return new Promise((resolve) => {
      if (resolveOpenRequest) resolveOpenRequest(null); // never leave an older request hanging
      resolveOpenRequest = resolve;

      const noteInput = byId("noteInput");
      noteInput.value = "";
      noteInput.maxLength = noteRules.maxLength;
      noteInput.placeholder = uiText.note.placeholder;
      byId("noteTitle").textContent = title || uiText.note.titleDefault;
      byId("noteIntro").textContent = intro || "";
      byId("noteContinueButton").textContent = uiText.note.continueButton;
      byId("noteCancelButton").textContent = uiText.note.cancelButton;
      refreshDialog();

      byId("noteModal").hidden = false;
      noteInput.focus();
    });
  }

  byId("noteInput").addEventListener("input", refreshDialog);
  byId("noteContinueButton").addEventListener("click", () => {
    const noteText = byId("noteInput").value.trim();
    if (
      noteText.length < noteRules.minLength ||
      noteText.length > noteRules.maxLength
    )
      return;
    closeDialog(noteText);
  });
  byId("noteCancelButton").addEventListener("click", () => closeDialog(null));
  byId("noteCloseButton").addEventListener("click", () => closeDialog(null));

  return Object.freeze({ open });
})();
