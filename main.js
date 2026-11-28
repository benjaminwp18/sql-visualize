const CONSTRAINTS_TEXTAREA = document.getElementById('constraints-textarea');
const MERMAID_SOURCE_TEXTAREA = document.getElementById('mermaid-source');
const RENDER_BUTTON = document.getElementById('render-button');
const DOWNLOAD_LINK = document.getElementById('download-link');
const MERMAID_PRE = document.getElementById('mermaid-pre');
const ERROR_MESSAGE = document.getElementById('error-message');
const INCLUDE_CONSTRAINT_NAMES = document.getElementById('include-constraint-names');
const DIRECTION_TOP_TO_BOTTOM = document.getElementById('direction-top-to-bottom');
const LAYOUT_SELECT = document.getElementById('layout-select');
const RENDER_CONTROLS = [
    CONSTRAINTS_TEXTAREA,
    MERMAID_SOURCE_TEXTAREA,
    RENDER_BUTTON,
    INCLUDE_CONSTRAINT_NAMES,
    DIRECTION_TOP_TO_BOTTOM,
    LAYOUT_SELECT
];

let downloadUrl = null;

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', layout: 'dagre' });
RENDER_BUTTON.addEventListener('click', writeMermaid);
MERMAID_SOURCE_TEXTAREA.addEventListener('change', renderDiagram);

/**
 * Parses CSV text into rows, supporting escaped quotes and quoted commas.
 * @param {string} text CSV content.
 * @returns {Promise<string[][]>} Parsed rows with surrounding whitespace trimmed.
 */
async function parseCSV(text) {
    const rows = [];
    let row = [];
    let value = '';
    let inQuotes = false;
    let afterQuote = false;

    for (let index = 0; index < text.length; index += 1) {
        if (index > 0 && index % 32768 === 0) {
            await yieldToBrowser();
        }
        const character = text[index];

        if (inQuotes) {
            if (character === '"') {
                if (text[index + 1] === '"') {
                    value += '"';
                    index += 1;
                }
                else {
                    inQuotes = false;
                    afterQuote = true;
                }
            }
            else {
                value += character;
            }
            continue;
        }

        if (afterQuote && character !== ',' && character !== '\r' && character !== '\n' && !/\s/.test(character)) {
            throw new Error('Unexpected text after a quoted CSV value.');
        }
        if (afterQuote && /\s/.test(character) && character !== '\r' && character !== '\n') {
            continue;
        }

        if (character === '"') {
            if (value.trim() !== '') {
                throw new Error('Unexpected quote in an unquoted CSV value.');
            }
            value = '';
            inQuotes = true;
        }
        else if (character === ',') {
            row.push(value.trim());
            value = '';
            afterQuote = false;
        }
        else if (character === '\r' || character === '\n') {
            row.push(value.trim());
            if (row.some((cell) => cell !== '')) {
                rows.push(row);
            }
            row = [];
            value = '';
            afterQuote = false;
            if (character === '\r' && text[index + 1] === '\n') {
                index += 1;
            }
        }
        else {
            value += character;
        }
    }

    if (inQuotes) {
        throw new Error('A quoted CSV value was not closed.');
    }
    row.push(value.trim());
    if (row.some((cell) => cell !== '')) {
        rows.push(row);
    }

    return rows;
}

/**
 * Builds a Mermaid use-case diagram with JSON tables from foreign-key CSV data.
 * @param {string} csvText CSV content, including its header row.
 * @param {boolean} includeConstraintNames Whether to label relationships with constraint names.
 * @param {'TB' | 'LR'} direction Mermaid diagram direction.
 * @param {'dagre' | 'elk'} layout Mermaid layout engine.
 * @returns {Promise<string>} Mermaid diagram source.
 */
async function buildDiagram(csvText, includeConstraintNames, direction, layout) {
    const rows = await parseCSV(csvText);
    if (rows.length === 0) {
        throw new Error('Enter a CSV header and at least one constraint row.');
    }

    const headers = rows[0];
    const requiredHeaders = [
        'FK_COLUMN',
        'CHILD_TABLE',
        'PARENT_SCHEMA',
        'PARENT_TABLE',
        'PARENT_COLUMN',
        'FK_CONSTRAINT_NAME'
    ];
    const indexes = new Map(headers.map((header, index) => [header, index]));
    const missingHeaders = requiredHeaders.filter((header) => !indexes.has(header));
    if (missingHeaders.length > 0) {
        throw new Error(`Missing CSV header${missingHeaders.length > 1 ? 's' : ''}: ${missingHeaders.join(', ')}.`);
    }

    /** @type {Map<string, Map<string, Set<string>>>} */
    const tables = new Map();
    /** @type {{childTable: string, parentTable: string, constraintName: string}[]} */
    const relationships = [];

    /**
     * Adds a column to a table, creating the table entry when necessary.
     * @param {string} tableName Table containing the column.
     * @param {string} fieldName Column name.
     * @param {string} role Column's relationship to this constraint.
     * @returns {void}
     */
    function addField(tableName, fieldName, role) {
        if (!tables.has(tableName)) {
            tables.set(tableName, new Map());
        }
        const fields = tables.get(tableName);
        if (!fields.has(fieldName)) {
            fields.set(fieldName, new Set());
        }
        fields.get(fieldName).add(role);
    }

    for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
        if (rowIndex > 1 && rowIndex % 500 === 0) {
            await yieldToBrowser();
        }
        const row = rows[rowIndex];
        if (row.length !== headers.length) {
            throw new Error(`Row ${rowIndex + 1} has ${row.length} columns; expected ${headers.length}.`);
        }

        const childTable = row[indexes.get('CHILD_TABLE')];
        const parentTable = row[indexes.get('PARENT_TABLE')];
        const foreignKeyColumn = row[indexes.get('FK_COLUMN')];
        const parentColumn = row[indexes.get('PARENT_COLUMN')];
        const constraintName = row[indexes.get('FK_CONSTRAINT_NAME')];

        if (!childTable || !parentTable || !foreignKeyColumn || !parentColumn) {
            throw new Error(`Row ${rowIndex + 1} must include child/parent tables and columns.`);
        }

        addField(childTable, foreignKeyColumn, 'FK');
        addField(parentTable, parentColumn, 'PK');
        relationships.push({ childTable, parentTable, constraintName });
    }

    if (relationships.length === 0) {
        throw new Error('The CSV must contain at least one constraint row.');
    }

    /** @type {Map<string, string>} */
    const tableIds = new Map();
    /** @type {Set<string>} */
    const usedTableIds = new Set();
    let processedTables = 0;
    for (const tableName of tables.keys()) {
        if (processedTables > 0 && processedTables % 500 === 0) {
            await yieldToBrowser();
        }
        const baseId = safeMemberName(tableName);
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
    for (const [tableName, fields] of tables) {
        if (processedTables > 0 && processedTables % 250 === 0) {
            await yieldToBrowser();
        }
        const id = tableIds.get(tableName);
        /** @type {Record<string, string>} */
        const tableData = {};
        let processedFields = 0;
        for (const [fieldName, roles] of fields) {
            if (processedFields > 0 && processedFields % 500 === 0) {
                await yieldToBrowser();
            }
            tableData[fieldName] = [...roles].join(', ');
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
    for (let relationshipIndex = 0; relationshipIndex < relationships.length; relationshipIndex += 1) {
        if (relationshipIndex > 0 && relationshipIndex % 500 === 0) {
            await yieldToBrowser();
        }
        const relationship = relationships[relationshipIndex];
        const parentId = tableIds.get(relationship.parentTable);
        const childId = tableIds.get(relationship.childTable);
        if (includeConstraintNames && relationship.constraintName) {
            lines.push(`${parentId} -- "${safeMemberName(relationship.constraintName)}" --> ${childId}`);
        }
        else {
            lines.push(`${parentId} --> ${childId}`);
        }
    }

    return lines.join('\n');
}

/**
 * Generates Mermaid source from the current inputs and renders it.
 * @returns {Promise<void>} Resolves after source generation and rendering.
 */
async function writeMermaid() {
    setRenderingState(true);
    try {
        clearMermaidArtifacts();
        ERROR_MESSAGE.textContent = '';
        MERMAID_SOURCE_TEXTAREA.value = '';
        await yieldToBrowser();
        const source = await buildDiagram(
            CONSTRAINTS_TEXTAREA.value,
            INCLUDE_CONSTRAINT_NAMES.checked,
            DIRECTION_TOP_TO_BOTTOM.checked ? 'TB' : 'LR',
            LAYOUT_SELECT.value
        );
        MERMAID_SOURCE_TEXTAREA.value = source;
        await renderDiagram();
    }
    catch (error) {
        MERMAID_PRE.replaceChildren();
        ERROR_MESSAGE.textContent = error instanceof Error ? error.message : String(error);
    }
    finally {
        setRenderingState(false);
    }
}

/**
 * Renders the current Mermaid source and reports Mermaid rendering errors.
 * @returns {Promise<void>} Resolves after Mermaid finishes rendering.
 */
async function renderDiagram() {
    try {
        clearMermaidArtifacts();
        ERROR_MESSAGE.textContent = '';
        MERMAID_PRE.replaceChildren();
        const { svg, bindFunctions } = await mermaid.render(`database-diagram-${Date.now()}`, MERMAID_SOURCE_TEXTAREA.value);
        MERMAID_PRE.innerHTML = svg;
        bindFunctions?.(MERMAID_PRE);
        updateDownloadLink();
    }
    catch (error) {
        ERROR_MESSAGE.textContent = error instanceof Error ? error.message : String(error);
    }
    finally {
        setRenderingState(false);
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
 * Disables diagram controls while generation and rendering are in progress.
 * @param {boolean} isRendering Whether a render operation is active.
 * @returns {void}
 */
function setRenderingState(isRendering) {
    for (const control of RENDER_CONTROLS) {
        control.disabled = isRendering;
    }
    RENDER_BUTTON.textContent = isRendering ? 'Loading...' : 'Render diagram';
    document.querySelector('main').setAttribute('aria-busy', String(isRendering));

    if (isRendering) {
        DOWNLOAD_LINK.removeAttribute('href');
        DOWNLOAD_LINK.setAttribute('aria-disabled', 'true');
        DOWNLOAD_LINK.tabIndex = -1;
        if (downloadUrl !== null) {
            URL.revokeObjectURL(downloadUrl);
            downloadUrl = null;
        }
    }
}

/**
 * Converts a table name to a Mermaid identifier.
 * @param {string} name Original member name.
 * @returns {string} Mermaid-safe identifier.
 */
function safeMemberName(name) {
    const identifier = name.replace(/[^A-Za-z0-9_]/g, '_') || '_';
    return /^[A-Za-z_]/.test(identifier) ? identifier : `T_${identifier}`;
}

/**
 * Yields to the browser so pending UI updates and input state can be painted.
 * @returns {Promise<void>} Resolves on the next timer task.
 */
function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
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
