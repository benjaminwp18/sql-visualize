const CONSTRAINTS_TEXTAREA = document.getElementById('constraints-textarea');
const PARSE_DATABASE_BUTTON = document.getElementById('parse-database-button');
const RUN_FRONTEND_BUTTON = document.getElementById('run-frontend-button');
const ERROR_MESSAGE = document.getElementById('error-message');
const DATABASE_STATUS = document.getElementById('database-status');

/** @type {?Database} */
let database = null;
/** @type {?Date} */
let lastParseTime = null;

PARSE_DATABASE_BUTTON.addEventListener('click', parseDatabase);
RUN_FRONTEND_BUTTON.addEventListener('click', () => runFrontend(renderMermaidFrontend));
CONSTRAINTS_TEXTAREA.addEventListener('change', updateDatabaseStatus);

/**
 * Parse the current CSV and store the resulting database.
 * @returns {!Promise<void>} resolves after parsing the csv
 */
async function parseDatabase() {
    setBusyState(true, 'parse');
    lastParseTime = new Date();
    database = null;
    updateDatabaseStatus();
    try {
        ERROR_MESSAGE.textContent = '';
        database = await buildDatabase(CONSTRAINTS_TEXTAREA.value);
    }
    catch (error) {
        showError(error);
    }
    finally {
        updateDatabaseStatus();
        setBusyState(false);
    }
}

/**
 * Run a visualizer frontend with the previously parsed database.
 * @param {(database: !Database) => !Promise<void>} frontend frontend renderer
 * @returns {!Promise<void>} resolves after the frontend finishes
 */
async function runFrontend(frontend) {
    if (database === null) {
        ERROR_MESSAGE.textContent = 'Parse the CSV before running a frontend.';
        return;
    }

    setBusyState(true, 'frontend');
    try {
        ERROR_MESSAGE.textContent = '';
        await frontend(database);
    }
    catch (error) {
        showError(error);
    }
    finally {
        setBusyState(false);
    }
}

/**
 * Update the database status when the CSV text changes.
 * @returns {void}
 */
function updateDatabaseStatus() {
    if (lastParseTime === null) {
        setDatabaseStatus('No CSV has been parsed.', 'unavailable');
        return;
    }

    const timestamp = `Last parse run locally at ${lastParseTime.toLocaleString()}.`;
    if (database === null) {
        setDatabaseStatus(`${timestamp} No database is available.`, 'unavailable');
        return;
    }

    const isDirty = hashCSV(CONSTRAINTS_TEXTAREA.value) !== database.csvHash;
    const comparison = isDirty
        ? 'Current CSV differs from the parsed database.'
        : 'Current CSV matches the parsed database.';
    setDatabaseStatus(
        `${timestamp} ${comparison}`,
        isDirty ? 'dirty' : 'current'
    );
}

/**
 * Update database status text and state classes.
 * @param {!string} text status message
 * @param {!('current' | 'dirty' | 'unavailable')} state database status
 * @returns {void}
 */
function setDatabaseStatus(text, state) {
    DATABASE_STATUS.textContent = text;
    DATABASE_STATUS.classList.toggle('is-current', state === 'current');
    DATABASE_STATUS.classList.toggle('is-dirty', state === 'dirty');
    DATABASE_STATUS.classList.toggle('is-unavailable', state === 'unavailable');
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

/**
 * Disable controls while parsing or running a frontend.
 * @param {!boolean} isBusy whether an operation is active
 * @param {?('parse' | 'frontend')} [operation] operation currently in progress
 * @returns {void}
 */
function setBusyState(isBusy, operation) {
    CONSTRAINTS_TEXTAREA.disabled = isBusy;
    PARSE_DATABASE_BUTTON.disabled = isBusy;
    RUN_FRONTEND_BUTTON.disabled = isBusy || database === null;
    PARSE_DATABASE_BUTTON.textContent = isBusy && operation === 'parse' ? 'Parsing...' : 'Parse CSV';
    RUN_FRONTEND_BUTTON.textContent = isBusy && operation === 'frontend' ? 'Running frontend...' : 'Run frontend';
    document.querySelector('main').setAttribute('aria-busy', String(isBusy));
}
