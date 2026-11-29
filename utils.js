/** @typedef {'pk' | 'fk'} ConstraintType */
/** @typedef {{name: !string, type: !string, constraintTypes: !Array<!ConstraintType>}} Field */
/** @typedef {{name: !string, fields: !Map<!string, !Field>}} Table */
/** @typedef {{name: !string, fkField: !Field, fkTable: !Table, pkField: !Field, pkTable: !Table}} Relationship */
/** @typedef {{csvHash: !number, tables: !Map<!string, !Table>, relationships: !Array<!Relationship>}} Database */

var SQLVUtils = (function () {
'use strict';

const ERROR_MESSAGE = document.getElementById('error-message');

/**
 * Calculate a 53-bit non-cryptographic hash of CSV text.
 * @param {!string} csvText csv text to hash
 * @returns {!number} hash value
 */
function hashCSV(csvText) {
    let firstHash = 0xdeadbeef ^ csvText.length;
    let secondHash = 0x41c6ce57 ^ csvText.length;
    for (let index = 0; index < csvText.length; index += 1) {
        const character = csvText.charCodeAt(index);
        firstHash = Math.imul(firstHash ^ character, 2654435761);
        secondHash = Math.imul(secondHash ^ character, 1597334677);
    }

    firstHash = Math.imul(firstHash ^ (firstHash >>> 16), 2246822507)
        ^ Math.imul(secondHash ^ (secondHash >>> 13), 3266489909);
    secondHash = Math.imul(secondHash ^ (secondHash >>> 16), 2246822507)
        ^ Math.imul(firstHash ^ (firstHash >>> 13), 3266489909);
    return 4294967296 * (2097151 & secondHash) + (firstHash >>> 0);
}

/**
 * Yield to the browser so pending ui updates and input state can be painted.
 * @returns {!Promise<void>} resolves on the next timer task
 */
function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Display an operation error.
 * @param {?} error error to display
 * @returns {void}
 */
function showError(error) {
    ERROR_MESSAGE.textContent = error instanceof Error ? error.message : String(error);
}

/**
 * Clear the shared error message.
 * @returns {void}
 */
function clearErrorMessage() {
    ERROR_MESSAGE.textContent = '';
}

return Object.freeze({
    hashCSV,
    yieldToBrowser,
    showError,
    clearErrorMessage
});
})();
