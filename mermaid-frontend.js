const MERMAID_SOURCE_TEXTAREA = document.getElementById('mermaid-source');
const DOWNLOAD_LINK = document.getElementById('download-link');
const MERMAID_PRE = document.getElementById('mermaid-pre');
const INCLUDE_CONSTRAINT_NAMES = document.getElementById('include-constraint-names');
const DIRECTION_TOP_TO_BOTTOM = document.getElementById('direction-top-to-bottom');
const LAYOUT_SELECT = document.getElementById('layout-select');
const MERMAID_CONTROLS = [
    MERMAID_SOURCE_TEXTAREA,
    INCLUDE_CONSTRAINT_NAMES,
    DIRECTION_TOP_TO_BOTTOM,
    LAYOUT_SELECT
];

let downloadUrl = null;

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', layout: 'dagre' });
MERMAID_SOURCE_TEXTAREA.addEventListener('change', renderMermaidSourceFromEditor);

/**
 * Converts structured database data into a Mermaid use-case diagram.
 * @param {Database} database Structured tables, fields, and relationships.
 * @param {boolean} includeConstraintNames Whether to label relationships with constraint names.
 * @param {'TB' | 'LR'} direction Mermaid diagram direction.
 * @param {'dagre' | 'elk'} layout Mermaid layout engine.
 * @returns {Promise<string>} Mermaid diagram source.
 */
async function buildMermaid(database, includeConstraintNames, direction, layout) {
    /** @type {Map<string, string>} */
    const tableIds = new Map();
    /** @type {Set<string>} */
    const usedTableIds = new Set();
    let processedTables = 0;
    for (const tableName of database.tables.keys()) {
        if (processedTables > 0 && processedTables % 500 === 0) {
            await yieldToBrowser();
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
            await yieldToBrowser();
        }
        const id = tableIds.get(tableName);
        /** @type {Record<string, string>} */
        const tableData = {};
        let processedFields = 0;
        for (const field of table.fields.values()) {
            if (processedFields > 0 && processedFields % 500 === 0) {
                await yieldToBrowser();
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
            await yieldToBrowser();
        }
        const relationship = database.relationships[i];
        const parentId = tableIds.get(relationship.pkTable.name);
        const childId = tableIds.get(relationship.fkTable.name);
        if (includeConstraintNames && relationship.name) {
            lines.push(`${parentId} -- "${safeMermaidMemberName(relationship.name)}" --> ${childId}`);
        }
        else {
            lines.push(`${parentId} --> ${childId}`);
        }
    }

    return lines.join('\n');
}

/**
 * Renders the parsed database using Mermaid.
 * @param {Database} database Database to visualize.
 * @returns {Promise<void>} Resolves after Mermaid finishes rendering.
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
 * Renders the Mermaid source currently in the editor.
 * @returns {Promise<void>} Resolves after Mermaid finishes rendering.
 */
async function renderMermaidSource() {
    clearMermaidOutput();
    const { svg, bindFunctions } = await mermaid.render(`database-diagram-${Date.now()}`, MERMAID_SOURCE_TEXTAREA.value);
    MERMAID_PRE.innerHTML = svg;
    bindFunctions?.(MERMAID_PRE);
    updateDownloadLink();
}

/**
 * Renders Mermaid source after it is edited directly.
 * @returns {Promise<void>} Resolves after Mermaid finishes rendering.
 */
async function renderMermaidSourceFromEditor() {
    setMermaidBusyState(true);
    clearErrorMessage();
    try {
        await renderMermaidSource();
    }
    catch (error) {
        showError(error);
    }
    finally {
        setMermaidBusyState(false);
    }
}

/**
 * Disables Mermaid controls during rendering.
 * @param {boolean} isBusy Whether Mermaid is rendering.
 * @returns {void}
 */
function setMermaidBusyState(isBusy) {
    for (const control of MERMAID_CONTROLS) {
        control.disabled = isBusy;
    }
}

/**
 * Creates a download URL for the currently rendered SVG.
 * @returns {void}
 */
function updateDownloadLink() {
    const svg = MERMAID_PRE.querySelector('svg');
    if (!svg) {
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
 * Converts a name to a Mermaid identifier.
 * @param {string} name Original member name.
 * @returns {string} Mermaid-safe identifier.
 */
function safeMermaidMemberName(name) {
    const identifier = name.replace(/[^A-Za-z0-9_]/g, '_') || '_';
    return /^[A-Za-z_]/.test(identifier) ? identifier : `T_${identifier}`;
}

/**
 * Removes temporary Mermaid render nodes left outside the preview element.
 * @returns {void}
 */
function clearMermaidArtifacts() {
    for (const element of document.querySelectorAll('body > div[id^="ddatabase-diagram-"]')) {
        element.remove();
    }
}

/**
 * Clears Mermaid output and disables its download link.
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
