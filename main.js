const CONSTRAINTS_TEXTAREA = document.getElementById('constraints-textarea');
const PARSE_DATABASE_BUTTON = document.getElementById('parse-database-button');
const RUN_FRONTEND_BUTTON = document.getElementById('run-frontend-button');
const ERROR_MESSAGE = document.getElementById('error-message');

let database = null;

PARSE_DATABASE_BUTTON.addEventListener('click', parseDatabase);
RUN_FRONTEND_BUTTON.addEventListener('click', () => runFrontend(renderMermaidFrontend));
CONSTRAINTS_TEXTAREA.addEventListener('input', invalidateDatabase);

/**
 * Parses the current CSV and stores the resulting database.
 * @returns {Promise<void>} Resolves after parsing the CSV.
 */
async function parseDatabase() {
    setBusyState(true, 'parse');
    try {
        ERROR_MESSAGE.textContent = '';
        database = null;
        database = await buildDatabase(CONSTRAINTS_TEXTAREA.value);
    }
    catch (error) {
        showError(error);
    }
    finally {
        setBusyState(false);
    }
}

/**
 * Runs a visualizer frontend with the previously parsed database.
 * @param {(database: Database) => Promise<void>} frontend Frontend renderer.
 * @returns {Promise<void>} Resolves after the frontend finishes.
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
 * Invalidates the parsed database when its CSV source changes.
 * @returns {void}
 */
function invalidateDatabase() {
    database = null;
    RUN_FRONTEND_BUTTON.disabled = true;
    ERROR_MESSAGE.textContent = '';
}

/**
 * Displays an operation error.
 * @param {unknown} error Error to display.
 * @returns {void}
 */
function showError(error) {
    ERROR_MESSAGE.textContent = error instanceof Error ? error.message : String(error);
}

/**
 * Clears the shared error message.
 * @returns {void}
 */
function clearErrorMessage() {
    ERROR_MESSAGE.textContent = '';
}

/**
 * Disables controls while parsing or running a frontend.
 * @param {boolean} isBusy Whether an operation is active.
 * @param {'parse' | 'frontend'} [operation] Operation currently in progress.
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
