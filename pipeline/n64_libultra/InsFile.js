const fs = require("fs");

/**
 * Parser for the SGI instrument bank source format (.ins) consumed by the ic tool.
 * Objects are returned in the order in which they are defined, which determines the layout of the compiled bank.
 *
 * Supported syntax:
 *   type name { key = value; key [index] = value; use ("file"); }
 * Comments may use the /* *\/ or // forms.  Numbers may contain a decimal point and may be followed by a time unit
 * (s or ms) in which case they are converted to microseconds, matching the PC version of ic.
 */
class InsFile {
    /** Array of {type, name, statements: [{key, index, value}]} in definition order */
    objects = [];

    static load(path) {
        try {
            return InsFile.parse(fs.readFileSync(path, "utf8"));
        }
        catch (e) {
            throw new Error(`Error parsing ${path}: ${e.message}`);
        }
    }

    static parse(text) {
        const insFile = new InsFile();
        const tokens = new InsTokenizer(text);

        while (!tokens.atEnd()) {
            const type = tokens.expect("identifier").value;
            const name = tokens.expect("identifier").value;
            const object = {type: type, name: name, statements: []};
            tokens.expect("{");

            while (!tokens.accept("}")) {
                object.statements.push(InsFile._parseStatement(tokens));
            }

            insFile.objects.push(object);
        }

        return insFile;
    }

    static _parseStatement(tokens) {
        const key = tokens.expect("identifier").value;
        const statement = {key: key, index: null, value: null};

        if (tokens.accept("(")) {
            // use ("file.aifc");
            statement.value = tokens.expect("string").value;
            tokens.expect(")");
        }
        else {
            if (tokens.accept("[")) {
                statement.index = tokens.expect("number").value;
                tokens.expect("]");
            }

            tokens.expect("=");
            const value = tokens.next();
            if (value.type !== "identifier" && value.type !== "number") {
                throw new Error(`Line ${value.line}: expected a value for ${key}`);
            }
            statement.value = value.value;
        }

        tokens.expect(";");
        return statement;
    }
}

class InsTokenizer {
    _tokens = [];
    _position = 0;

    constructor(text) {
        const tokenPattern = /\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"([^"]*)"|(-?\d+(?:\.\d+)?)(ms|s)?(?![A-Za-z_])|([A-Za-z_][A-Za-z0-9_]*)|([{}()\[\]=;])/y;
        let line = 1;

        while (tokenPattern.lastIndex < text.length) {
            const start = tokenPattern.lastIndex;
            const match = tokenPattern.exec(text);

            if (match === null) {
                throw new Error(`Line ${line}: unexpected character '${text[start]}'`);
            }

            if (match[1] !== undefined) {
                this._tokens.push({type: "string", value: match[1], line: line});
            }
            else if (match[2] !== undefined) {
                this._tokens.push({type: "number", value: InsTokenizer._parseNumber(match[2], match[3]), line: line});
            }
            else if (match[4] !== undefined) {
                this._tokens.push({type: "identifier", value: match[4], line: line});
            }
            else if (match[5] !== undefined) {
                this._tokens.push({type: match[5], value: match[5], line: line});
            }

            line += (match[0].match(/\n/g) || []).length;
        }
    }

    static _parseNumber(text, unit) {
        let value = parseFloat(text);

        if (unit === "s") {
            value *= 1000000;
        }
        else if (unit === "ms") {
            value *= 1000;
        }

        // numbers are treated as integers, fractions are omitted
        return Math.trunc(value);
    }

    atEnd() {
        return this._position >= this._tokens.length;
    }

    next() {
        if (this.atEnd()) {
            throw new Error("Unexpected end of file");
        }

        return this._tokens[this._position++];
    }

    accept(type) {
        if (!this.atEnd() && this._tokens[this._position].type === type) {
            this._position += 1;
            return true;
        }

        return false;
    }

    expect(type) {
        const token = this.next();

        if (token.type !== type) {
            throw new Error(`Line ${token.line}: expected ${type} but found '${token.value}'`);
        }

        return token;
    }
}

module.exports = InsFile;
