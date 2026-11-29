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
 * @typedef {'pk' | 'fk'} ConstraintType
 */

class Field {
    /**
     * @param {string} name Field name.
     * @param {string} type Field datatype.
     * @param {ConstraintType[]} [constraintTypes] What kinds of constraints this field has.
     */
    constructor(name, type, constraintTypes = []) {
        this.name = name;
        this.type = type;
        this.constraintTypes = [...constraintTypes];
    }

    /**
     * Adds a constraint role unless it is already present.
     * @param {ConstraintType} constraintType Constraint role to add.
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
     * @param {string} name Table name.
     * @param {Map<string, Field>} [fields] Starting fields.
     */
    constructor(name, fields = new Map()) {
        this.name = name;
        this.fields = new Map(fields);
    }

    /**
     * Gets or creates a field and adds its constraint role.
     * @param {string} name Field name.
     * @param {ConstraintType} constraintType Constraint role to add.
     * @returns {Field} The table field.
     */
    addField(name, constraintType) {
        let field = this.fields.get(name);
        if (!field) {
            field = new Field(name, '');
            this.fields.set(name, field);
        }
        field.addConstraintType(constraintType);
        return field;
    }
}

class Relationship {
    /**
     * @param {string} name Constraint name.
     * @param {Field} fkField Foreign-key field.
     * @param {Table} fkTable Table containing the foreign key.
     * @param {Field} pkField Referenced primary-key field.
     * @param {Table} pkTable Table containing the primary key.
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
 * Stores the tables and relationships parsed from the constraint data.
 */
class Database {
    constructor() {
        /** @type {Map<string, Table>} */
        this.tables = new Map();
        /** @type {Relationship[]} */
        this.relationships = [];
    }

    /**
     * Gets or creates a table in the database.
     * @param {string} name Table name.
     * @returns {Table} The table.
     */
    getOrCreateTable(name) {
        let table = this.tables.get(name);
        if (!table) {
            table = new Table(name);
            this.tables.set(name, table);
        }
        return table;
    }
}

/**
 * Creates structured tables, fields, and relationships from foreign-key CSV data.
 * @param {string} csvText CSV content, including its header row.
 * @returns {Promise<Database>} Parsed database structure.
 */
async function buildDatabase(csvText) {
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

    const database = new Database();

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

        const fkTable = database.getOrCreateTable(childTable);
        const fkField = fkTable.addField(foreignKeyColumn, 'fk');
        const pkTable = database.getOrCreateTable(parentTable);
        const pkField = pkTable.addField(parentColumn, 'pk');
        database.relationships.push(new Relationship(constraintName, fkField, fkTable, pkField, pkTable));
    }

    if (database.relationships.length === 0) {
        throw new Error('The CSV must contain at least one constraint row.');
    }

    return database;
}

/**
 * Yields to the browser so pending UI updates and input state can be painted.
 * @returns {Promise<void>} Resolves on the next timer task.
 */
function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}
