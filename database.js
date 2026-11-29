/**
 * Parse CSV text into rows, supporting escaped quotes and quoted commas.
 * @param {!string} text CSV text to parse
 * @returns {!Promise<!Array<!Array<!string>>>} parsed rows with surrounding whitespace trimmed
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
 * @typedef {'pk' | 'fk'} ConstraintType
 */

class Field {
    /**
     * @param {!string} name the name of the field
     * @param {!string} type field datatype
     * @param {?Array<!ConstraintType>} [constraintTypes] constraint roles assigned to the field
     */
    constructor(name, type, constraintTypes = []) {
        this.name = name;
        this.type = type;
        this.constraintTypes = [...(constraintTypes ?? [])];
    }

    /**
     * Add a constraint role unless it is already present.
     * @param {!ConstraintType} constraintType role to add
     * @returns {void}
     */
    addConstraintType(constraintType) {
        if (!this.constraintTypes.includes(constraintType)) {
            this.constraintTypes.push(constraintType);
        }
    }
}

class Table {
    /**
     * @param {!string} name the name of the table
     * @param {?Map<!string, !Field>} [fields] initial fields indexed by name
     */
    constructor(name, fields = new Map()) {
        this.name = name;
        this.fields = new Map(fields ?? []);
    }

    /**
     * Get or create a field and add its constraint role.
     * @param {!string} name the name of the field to add/get
     * @param {!ConstraintType} constraintType role to add
     * @returns {!Field} field with the constraint role
     */
    getOrAddField(name, constraintType) {
        let field = this.fields.get(name);
        if (field === undefined) {
            field = new Field(name, '');
            this.fields.set(name, field);
        }
        field.addConstraintType(constraintType);
        return field;
    }
}

class Relationship {
    /**
     * @param {!string} name foreign-key constraint name
     * @param {!Field} fkField foreign-key field
     * @param {!Table} fkTable table containing the foreign key
     * @param {!Field} pkField referenced primary-key field
     * @param {!Table} pkTable table containing the primary key
     */
    constructor(name, fkField, fkTable, pkField, pkTable) {
        this.name = name;
        this.fkField = fkField;
        this.fkTable = fkTable;
        this.pkField = pkField;
        this.pkTable = pkTable;
    }
}

/**
 * Store tables and relationships parsed from the constraint data.
 */
class Database {
    /**
     * @param {!number} csvHash hash of the source csv
     */
    constructor(csvHash) {
        /** @type {!number} */
        this.csvHash = csvHash;
        /** @type {!Map<!string, !Table>} */
        this.tables = new Map();
        /** @type {!Array<!Relationship>} */
        this.relationships = [];
    }

    /**
     * Get or create a table in the database.
     * @param {!string} name the name of the table to get or create
     * @returns {!Table} table registered in the database
     */
    getOrAddTable(name) {
        let table = this.tables.get(name);
        if (table === undefined) {
            table = new Table(name);
            this.tables.set(name, table);
        }
        return table;
    }
}

/**
 * Create structured tables, fields, and relationships from foreign-key CSV data.
 * @param {!string} csvText the CSV string to parse
 * @returns {!Promise<!Database>} database parsed from the CSV
 */
async function buildDatabase(csvText) {
    const csvHash = hashCSV(csvText);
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

    const database = new Database(csvHash);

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

        if (childTable === '' || parentTable === '' || foreignKeyColumn === '' || parentColumn === '') {
            throw new Error(`Row ${rowIndex + 1} must include child/parent tables and columns.`);
        }

        const fkTable = database.getOrAddTable(childTable);
        const fkField = fkTable.getOrAddField(foreignKeyColumn, 'fk');
        const pkTable = database.getOrAddTable(parentTable);
        const pkField = pkTable.getOrAddField(parentColumn, 'pk');
        database.relationships.push(new Relationship(constraintName, fkField, fkTable, pkField, pkTable));
    }

    if (database.relationships.length === 0) {
        throw new Error('The CSV must contain at least one constraint row.');
    }

    return database;
}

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
 * Yield to the browser so pending UI updates and input state can be painted.
 * @returns {!Promise<void>} resolves on the next timer task
 */
function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}
