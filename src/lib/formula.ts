/**
 * Tiny, safe arithmetic evaluator for the supplier's spot-price formula.
 *
 * Supported: numbers (dot or comma decimals), + - * × / ÷ ^, parentheses,
 * unary minus, the functions max(a; b) min(a; b) abs(x) round(x) (arguments
 * separated by ';' because the comma is a decimal) and these variables
 * (case-insensitive):
 *   BELPEX / spot_eur_mwh  spot price in €/MWh   (rate card notation)
 *   spot                   spot price in ¢/kWh   (= BELPEX / 10)
 * No eval / Function: input is parsed by a recursive-descent parser.
 */
export interface FormulaVars {
    belpex: number; // €/MWh
    spot: number;   // ¢/kWh
}

type Node =
    | { t: 'num'; v: number }
    | { t: 'var'; name: 'belpex' | 'spot' }
    | { t: 'neg'; a: Node }
    | { t: 'bin'; op: string; a: Node; b: Node }
    | { t: 'fn'; name: string; args: Node[] };

const FUNCTIONS: Record<string, (...a: number[]) => number> = {
    max: Math.max,
    min: Math.min,
    abs: Math.abs,
    round: Math.round
};

const VARIABLES: Record<string, 'belpex' | 'spot'> = {
    belpex: 'belpex',
    'belpex-h': 'belpex',
    spot_eur_mwh: 'belpex',
    spot: 'spot'
};

function tokenize(src: string): string[] {
    const tokens: string[] = [];
    const re = /\s*(\d+(?:[.,]\d+)?|\d*[.,]\d+|[A-Za-z_][A-Za-z0-9_]*(?:-[Hh])?|[-+*/^();×÷])/y;
    let i = 0;
    while (i < src.length) {
        if (/^\s*$/.test(src.slice(i))) break;
        re.lastIndex = i;
        const m = re.exec(src);
        if (!m) throw new Error(`Onverwacht teken bij "${src.slice(i).trim().slice(0, 8)}"`);
        tokens.push(m[1]);
        i = re.lastIndex;
    }
    return tokens;
}

function parse(src: string): Node {
    const tokens = tokenize(src);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    function expression(): Node {
        let left = term();
        while (peek() === '+' || peek() === '-') left = { t: 'bin', op: next(), a: left, b: term() };
        return left;
    }
    function term(): Node {
        let left = unary();
        while (peek() === '*' || peek() === '×' || peek() === '/' || peek() === '÷') {
            const op = next();
            left = { t: 'bin', op: op === '×' ? '*' : op === '÷' ? '/' : op, a: left, b: unary() };
        }
        return left;
    }
    function unary(): Node {
        if (peek() === '-') { next(); return { t: 'neg', a: unary() }; }
        if (peek() === '+') { next(); return unary(); }
        return power();
    }
    function power(): Node {
        const base = primary();
        if (peek() === '^') { next(); return { t: 'bin', op: '^', a: base, b: unary() }; }
        return base;
    }
    function primary(): Node {
        const tok = next();
        if (tok === undefined) throw new Error('Formule is onvolledig');
        if (/^[\d.,]/.test(tok)) {
            const v = parseFloat(tok.replace(',', '.'));
            if (isNaN(v)) throw new Error(`Ongeldig getal "${tok}"`);
            return { t: 'num', v };
        }
        if (tok === '(') {
            const e = expression();
            if (next() !== ')') throw new Error('Haakje sluiten ontbreekt');
            return e;
        }
        if (/^[A-Za-z_]/.test(tok)) {
            const key = tok.toLowerCase();
            if (peek() === '(') {
                if (!(key in FUNCTIONS)) throw new Error(`Onbekende functie "${tok}"`);
                next();
                const args: Node[] = [];
                if (peek() !== ')') {
                    args.push(expression());
                    // comma is a decimal separator, so arguments are separated by ';'
                    while (peek() === ';') { next(); args.push(expression()); }
                }
                if (next() !== ')') throw new Error('Haakje sluiten ontbreekt');
                if (args.length === 0) throw new Error(`${tok}() heeft argumenten nodig`);
                return { t: 'fn', name: key, args };
            }
            const v = VARIABLES[key];
            if (!v) throw new Error(`Onbekende variabele "${tok}" (gebruik BELPEX of spot)`);
            return { t: 'var', name: v };
        }
        throw new Error(`Onverwacht "${tok}"`);
    }

    const ast = expression();
    if (pos < tokens.length) throw new Error(`Onverwacht "${tokens[pos]}"`);
    return ast;
}

function run(n: Node, vars: FormulaVars): number {
    switch (n.t) {
        case 'num': return n.v;
        case 'var': return vars[n.name];
        case 'neg': return -run(n.a, vars);
        case 'fn': return FUNCTIONS[n.name](...n.args.map((a) => run(a, vars)));
        case 'bin': {
            const a = run(n.a, vars), b = run(n.b, vars);
            switch (n.op) {
                case '+': return a + b;
                case '-': return a - b;
                case '*': return a * b;
                case '/': return a / b;
                default: return Math.pow(a, b);
            }
        }
    }
}

const cache = new Map<string, ((spotCent: number) => number) | null>();

/** Compile a formula to a function ¢/kWh (spot) → ¢/kWh (price). Null when invalid. */
export function compileSpotFormula(src: string): ((spotCent: number) => number) | null {
    const cached = cache.get(src);
    if (cached !== undefined) return cached;
    let fn: ((spotCent: number) => number) | null = null;
    try {
        const ast = parse(src);
        fn = (spotCent) => run(ast, { belpex: spotCent * 10, spot: spotCent });
        if (!isFinite(fn(10))) fn = null;
    } catch {
        fn = null;
    }
    cache.set(src, fn);
    return fn;
}

/** Validation message for the settings UI, or null when the formula works. */
export function formulaError(src: string): string | null {
    try {
        const v = run(parse(src), { belpex: 100, spot: 10 });
        return isFinite(v) ? null : 'Formule geeft geen geldig getal';
    } catch (e) {
        return e instanceof Error ? e.message : 'Ongeldige formule';
    }
}
