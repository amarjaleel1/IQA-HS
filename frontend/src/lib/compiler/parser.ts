import { makeDiagnostic } from "./diagnostics";
import type { Diagnostic, ExprNode, FilterNode, QueryNode, Span, Token, TokenKind } from "./types";

/** Tokens that can be read as a plain search term (contextual keywords are demoted). */
const TERMLIKE: ReadonlySet<TokenKind> = new Set([
  "WORD",
  "NUMBER",
  "ACTION",
  "TARGET",
  "LANGUAGE",
  "RELATION",
  "LIMIT",
]);
const UNARY_START: ReadonlySet<TokenKind> = new Set([...TERMLIKE, "PHRASE", "MINUS", "NOT"]);

export type ParseResult = { ast: QueryNode; diagnostics: Diagnostic[] };

/**
 * Recursive-descent parser for the grammar in docs/GRAMMAR.md:
 *
 *   query       = [ ACTION ] , { prefix_item } , { body_item } , EOF ;
 *   prefix_item = TARGET | LANGUAGE | filter | limit | "and" ;
 *   body_item   = RELATION | "and" | filter | limit | disjunction ;
 *   disjunction = unary , { "or" , unary } ;
 *   unary       = { "NOT" | "-" } , primary ;
 *   primary     = PHRASE | term ;
 *   filter      = FIELD , ":" , value ;
 *   limit       = LIMIT , NUMBER ;
 *
 * The prefix ends at the first relation word or the first search term; after that,
 * TARGET/LANGUAGE/ACTION/LIMIT words are ordinary terms. It recovers after errors so
 * that every problem in the query is reported at once.
 */
export function parse(tokens: Token[], source: string): ParseResult {
  const diagnostics: Diagnostic[] = [];
  let pos = 0;

  const peek = (o = 0) => tokens[Math.min(pos + o, tokens.length - 1)];
  const advance = () => tokens[pos++];
  const error = (code: string, message: string, span: Span, hint?: string) =>
    diagnostics.push(makeDiagnostic(source, { code, severity: "error", stage: "parser", message, span, hint }));

  const ast: QueryNode = {
    kind: "Query",
    action: null,
    targets: [],
    languages: [],
    filters: [],
    limits: [],
    body: [],
    span: { start: 0, end: source.length },
  };

  const parsePrimary = (): ExprNode | null => {
    const t = peek();
    if (t.kind === "PHRASE") {
      advance();
      return { kind: "Phrase", text: t.value, span: t.span };
    }
    if (TERMLIKE.has(t.kind)) {
      advance();
      return { kind: "Term", text: t.lexeme, span: t.span };
    }
    return null;
  };

  const parseUnary = (): ExprNode | null => {
    const ops: Token[] = [];
    while (peek().kind === "NOT" || peek().kind === "MINUS") ops.push(advance());
    const primary = parsePrimary();
    if (!primary) {
      if (ops.length > 0) {
        const op = ops[ops.length - 1];
        error("P002", `'${op.lexeme}' must be followed by a term or phrase.`, op.span, 'Example: csv -excel or csv NOT "excel export".');
      }
      return null;
    }
    let node: ExprNode = primary;
    for (let k = ops.length - 1; k >= 0; k--) {
      node = { kind: "Not", operand: node, span: { start: ops[k].span.start, end: node.span.end } };
    }
    return node;
  };

  const parseDisjunction = (): ExprNode | null => {
    const first = parseUnary();
    if (!first) return null;
    const operands: ExprNode[] = [first];
    while (peek().kind === "OR") {
      const orTok = advance();
      if (!UNARY_START.has(peek().kind)) {
        error("P001", "'OR' needs a term on both sides.", orTok.span, "Example: csv OR json.");
        break;
      }
      const next = parseUnary();
      if (next) operands.push(next);
    }
    if (operands.length === 1) return first;
    return {
      kind: "Or",
      operands,
      span: { start: operands[0].span.start, end: operands[operands.length - 1].span.end },
    };
  };

  const parseFilter = () => {
    const field = advance(); // FIELD
    const colon = advance(); // COLON (the lexer only emits FIELD when ':' follows)
    const v = peek();
    if (v.kind === "PHRASE" || TERMLIKE.has(v.kind)) {
      advance();
      const node: FilterNode = {
        kind: "Filter",
        field: { value: field.value, span: field.span },
        value: { value: v.kind === "PHRASE" ? v.value.toLowerCase() : v.lexeme.toLowerCase(), span: v.span },
        span: { start: field.span.start, end: v.span.end },
      };
      ast.filters.push(node);
    } else {
      error("P003", `Filter '${field.lexeme}:' is missing a value.`, { start: field.span.start, end: colon.span.end }, `Example: ${field.lexeme}:python.`);
    }
  };

  if (peek().kind === "ACTION") {
    const t = advance();
    ast.action = { value: t.value, span: t.span };
  }

  let inPrefix = true;
  let clauses = 0;

  while (peek().kind !== "EOF") {
    const t = peek();

    if (inPrefix && t.kind === "TARGET") {
      advance();
      ast.targets.push({ value: t.value, span: t.span });
      continue;
    }
    if (inPrefix && t.kind === "LANGUAGE") {
      advance();
      ast.languages.push({ value: t.value, span: t.span });
      continue;
    }

    switch (t.kind) {
      case "FIELD":
        parseFilter();
        clauses++;
        continue;
      case "LIMIT":
        if (peek(1).kind === "NUMBER") {
          advance();
          const n = advance();
          ast.limits.push({ value: Number.parseInt(n.value, 10), span: { start: t.span.start, end: n.span.end } });
          clauses++;
          continue;
        }
        break; // "rate limit handling": an ordinary term
      case "RELATION":
        advance();
        inPrefix = false;
        continue;
      case "AND": {
        advance();
        const next = peek().kind;
        // "documents and functions": a conjunction between prefix qualifiers is fine.
        const hasLeft = clauses > 0 || ast.targets.length > 0 || ast.languages.length > 0;
        if (!hasLeft || next === "EOF" || next === "OR" || next === "AND") {
          error("P005", "'AND' needs a term on both sides.", t.span);
        }
        continue;
      }
      case "OR":
        advance();
        error("P001", "'OR' needs a term on both sides.", t.span, "Example: csv OR json.");
        continue;
      case "LPAREN":
      case "RPAREN":
        advance();
        error("P004", "Grouping with parentheses is not supported.", t.span, "Juxtaposition means AND and binds weaker than OR: `parse csv OR json` = parse AND (csv OR json).");
        continue;
      case "COLON":
        advance();
        error("P003", "':' must follow a field name such as lang, kind, type or symbol.", t.span);
        continue;
      default:
        break;
    }

    if (UNARY_START.has(t.kind)) {
      inPrefix = false;
      const expr = parseDisjunction();
      if (expr) {
        ast.body.push(expr);
        clauses++;
      } else if (peek() === t) {
        advance(); // guarantee progress after an error
      }
      continue;
    }

    advance(); // unreachable for well-formed token streams; keeps the loop total
  }

  return { ast, diagnostics };
}
