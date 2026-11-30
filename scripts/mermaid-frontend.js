var SQLVMermaidFrontend = (function () {
'use strict';

const MERMAID_SOURCE_TEXTAREA = document.getElementById('mermaid-source');
const DOWNLOAD_LINK = document.getElementById('download-link');
const MERMAID_PRE = document.getElementById('mermaid-pre');
const INCLUDE_CONSTRAINT_NAMES = document.getElementById('include-constraint-names');
const DIRECTION_TOP_TO_BOTTOM = document.getElementById('direction-top-to-bottom');
const LAYOUT_SELECT = document.getElementById('layout-select');
const SYSTEM_COLOR_SCHEME = window.matchMedia('(prefers-color-scheme: dark)');
const MERMAID_CONTROLS = [
    MERMAID_SOURCE_TEXTAREA,
    INCLUDE_CONSTRAINT_NAMES,
    DIRECTION_TOP_TO_BOTTOM,
    LAYOUT_SELECT
];

let downloadUrl = null;

initializeMermaid();
SYSTEM_COLOR_SCHEME.addEventListener('change', updateMermaidTheme);
MERMAID_SOURCE_TEXTAREA.addEventListener('change', renderMermaidSourceFromEditor);

/**
 * Convert structured database data into a Mermaid use-case diagram.
 * @param {!Database} database database to visualize
 * @param {!boolean} includeConstraintNames whether to label relationships with constraint names
 * @param {!('TB' | 'LR')} direction diagram flow direction
 * @param {!('dagre' | 'elk')} layout mermaid layout engine
 * @returns {!Promise<!string>} mermaid diagram source
 */
async function buildMermaid(database, includeConstraintNames, direction, layout) {
    /** @type {!Map<!string, !string>} */
    const tableIds = new Map();
    /** @type {!Set<!string>} */
    const usedTableIds = new Set();
    let processedTables = 0;
    for (const tableName of database.tables.keys()) {
        if (processedTables > 0 && processedTables % 500 === 0) {
            await SQLVUtils.yieldToBrowser();
        }
        const baseId = safeMermaidMemberName(tableName);
        let tableId = baseId;
        let suffix = 2;
        while (usedTableIds.has(tableId)) {
            tableId = `${baseId}_${suffix}`;
            suffix += 1;
        }
        tableIds.set(tableName, tableId);
        usedTableIds.add(tableId);
        processedTables += 1;
    }

    const lines = [
        '---',
        'config:',
        `  layout: ${layout}`,
        '---',
        'usecase-beta',
        `direction ${direction}`
    ];
    processedTables = 0;
    for (const [tableName, table] of database.tables) {
        if (processedTables > 0 && processedTables % 250 === 0) {
            await SQLVUtils.yieldToBrowser();
        }
        const id = tableIds.get(tableName);
        /** @type {!Record<!string, !string>} */
        const tableData = {};
        let processedFields = 0;
        for (const field of table.fields.values()) {
            if (processedFields > 0 && processedFields % 500 === 0) {
                await SQLVUtils.yieldToBrowser();
            }
            tableData[field.name] = field.constraintTypes.map((type) => type.toUpperCase()).join(', ');
            processedFields += 1;
        }
        lines.push(`json ${id}@{`);
        const entries = Object.entries(tableData);
        for (let index = 0; index < entries.length; index += 1) {
            const [fieldName, role] = entries[index];
            const comma = index < entries.length - 1 ? ',' : '';
            lines.push(`  ${JSON.stringify(fieldName)}: ${JSON.stringify(role)}${comma}`);
        }
        lines.push('}');
        processedTables += 1;
    }
    for (let i = 0; i < database.relationships.length; i += 1) {
        if (i > 0 && i % 500 === 0) {
            await SQLVUtils.yieldToBrowser();
        }
        const relationship = database.relationships[i];
        const parentId = tableIds.get(relationship.pkTable.name);
        const childId = tableIds.get(relationship.fkTable.name);
        if (includeConstraintNames && relationship.name !== '') {
            lines.push(`${parentId} -- "${safeMermaidMemberName(relationship.name)}" --> ${childId}`);
        }
        else {
            lines.push(`${parentId} --> ${childId}`);
        }
    }

    return lines.join('\n');
}

/**
 * Render the parsed database using Mermaid.
 * @param {!Database} database database to visualize
 * @returns {!Promise<void>} resolves after mermaid finishes rendering
 */
async function renderMermaidFrontend(database) {
    setMermaidBusyState(true);
    clearMermaidOutput();
    MERMAID_SOURCE_TEXTAREA.value = '';
    try {
        const source = await buildMermaid(
            database,
            INCLUDE_CONSTRAINT_NAMES.checked,
            DIRECTION_TOP_TO_BOTTOM.checked ? 'TB' : 'LR',
            LAYOUT_SELECT.value
        );
        MERMAID_SOURCE_TEXTAREA.value = source;
        await renderMermaidSource();
    }
    finally {
        setMermaidBusyState(false);
    }
}

/**
 * Render the Mermaid source currently in the editor.
 * @returns {!Promise<void>} resolves after mermaid finishes rendering
 */
async function renderMermaidSource() {
    clearMermaidOutput();
    const { svg, bindFunctions } = await mermaid.render(`database-diagram-${Date.now()}`, MERMAID_SOURCE_TEXTAREA.value);
    MERMAID_PRE.innerHTML = svg;
    bindFunctions?.(MERMAID_PRE);
    updateDownloadLink();
}

/**
 * Render Mermaid source after it is edited directly.
 * @returns {!Promise<void>} resolves after Mermaid finishes rendering
 */
async function renderMermaidSourceFromEditor() {
    setMermaidBusyState(true);
    SQLVUtils.clearErrorMessage();
    try {
        await renderMermaidSource();
    }
    catch (error) {
        SQLVUtils.showError(error);
    }
    finally {
        setMermaidBusyState(false);
    }
}

/**
 * Initialize Mermaid with the system color scheme.
 * @returns {void}
 */
function initializeMermaid() {
    mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        layout: 'dagre',
        theme: SYSTEM_COLOR_SCHEME.matches ? 'dark' : 'mermaid'
    });
}

/**
 * Update Mermaid's theme when the system color scheme changes.
 * @returns {void}
 */
function updateMermaidTheme() {
    initializeMermaid();
    if (MERMAID_PRE.querySelector('svg') !== null) {
        void renderMermaidSourceFromEditor();
    }
}

/**
 * Disable Mermaid controls during rendering.
 * @param {!boolean} isBusy whether mermaid is rendering
 * @returns {void}
 */
function setMermaidBusyState(isBusy) {
    for (const control of MERMAID_CONTROLS) {
        control.disabled = isBusy;
    }
}

/**
 * Create a download URL for the currently rendered SVG.
 * @returns {void}
 */
function updateDownloadLink() {
    const svg = MERMAID_PRE.querySelector('svg');
    if (svg === null) {
        return;
    }

    if (downloadUrl !== null) {
        URL.revokeObjectURL(downloadUrl);
    }

    const downloadableSvg = svg.cloneNode(true);
    downloadableSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const svgText = new XMLSerializer().serializeToString(downloadableSvg);
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    downloadUrl = URL.createObjectURL(svgBlob);
    DOWNLOAD_LINK.href = downloadUrl;
    DOWNLOAD_LINK.download = 'database-diagram.svg';
    DOWNLOAD_LINK.removeAttribute('aria-disabled');
    DOWNLOAD_LINK.removeAttribute('tabindex');
}

/**
 * Convert a name to a Mermaid identifier.
 * @param {!string} name original member name
 * @returns {!string} mermaid-safe identifier
 */
function safeMermaidMemberName(name) {
    const identifier = name.replace(/[^A-Za-z0-9_]/g, '_') || '_';
    return /^[A-Za-z_]/.test(identifier) ? identifier : `T_${identifier}`;
}

/**
 * Remove temporary Mermaid render nodes left outside the preview element.
 * @returns {void}
 */
function clearMermaidArtifacts() {
    for (const element of document.querySelectorAll('body > div[id^="ddatabase-diagram-"]')) {
        element.remove();
    }
}

/**
 * Clear Mermaid output and disable its download link.
 * @returns {void}
 */
function clearMermaidOutput() {
    clearMermaidArtifacts();
    MERMAID_PRE.replaceChildren();
    DOWNLOAD_LINK.removeAttribute('href');
    DOWNLOAD_LINK.setAttribute('aria-disabled', 'true');
    DOWNLOAD_LINK.tabIndex = -1;
    if (downloadUrl !== null) {
        URL.revokeObjectURL(downloadUrl);
        downloadUrl = null;
    }
}

return Object.freeze({ renderMermaidFrontend });
})();
