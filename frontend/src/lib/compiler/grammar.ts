/**
 * The query language grammar (ISO 14977 EBNF), as implemented by parser.ts and
 * semantic_search/compiler/parser.py. Shown in the Compiler Workbench and reproduced in
 * docs/GRAMMAR.md. Keywords are contextual: they are structural only where the grammar
 * expects them (the prefix), and ordinary terms elsewhere.
 */
export const GRAMMAR_EBNF = `query        = [ ACTION ] , { prefix_item } , { body_item } , EOF ;

prefix_item  = TARGET | LANGUAGE | filter | limit | AND ;
body_item    = RELATION | AND | filter | limit | disjunction ;
               (* the prefix ends at the first RELATION or search term *)

disjunction  = unary , { OR , unary } ;        (* OR binds tighter than juxtaposition *)
unary        = { NOT | MINUS } , primary ;
primary      = PHRASE | term ;
term         = WORD | NUMBER | ACTION | TARGET | LANGUAGE | RELATION | LIMIT ;
               (* inside the body, keywords are ordinary terms *)

filter       = FIELD , ":" , ( term | PHRASE ) ;
limit        = LIMIT , NUMBER ;

(* ---- lexical grammar ---- *)
ACTION    = "find" | "show" | "search" | "locate" | "get" | "list" | "fetch" ;
TARGET    = "function(s)" | "method(s)" | "class(es)" | "code" | "file(s)"
          | "document(s)" | "doc(s)" | "note(s)" | "paper(s)" ;
LANGUAGE  = "python" | "py" | "javascript" | "js" | "java" | "typescript" | "ts" ;
RELATION  = "that" | "which" | "where" | "with" | "about" | "for" | "on" | "in"
          | "related" | "to" | "regarding" | "containing" ;
LIMIT     = "limit" | "top" | "first" ;
FIELD     = word immediately followed by ":" ;     (* lang kind type ext symbol *)
OR        = "or" | "OR" ;   AND = "and" | "AND" ;   NOT = "NOT" (upper case only) ;
MINUS     = "-" immediately followed by a term or phrase ;
PHRASE    = '"' , { any character except '"' and line breaks } , '"' ;
NUMBER    = digit , { digit } ;
WORD      = (letter | digit | "_" | "#" | "+") , { letter | mark | digit | "_" | "#" | "+" | "." | "'" | "-" } ;
            (* Unicode letters/marks: naïve, 日本語; trailing . ' - are not part of a word *)`;

/** Semantic rules enforced after parsing, with their diagnostic codes. */
export const SEMANTIC_RULES: Array<{ code: string; rule: string }> = [
  { code: "S001", rule: "Filter fields must be one of lang/language, kind, type/ext, symbol." },
  { code: "S002", rule: "Filter values must belong to the field's domain (e.g. lang ∈ {python, javascript, java, typescript})." },
  { code: "S004", rule: "Constraints on the same field must agree; language, symbol and code types imply kind=code." },
  { code: "S007", rule: "A limit may appear only once." },
  { code: "S008", rule: "A limit must be between 1 and 100." },
  { code: "S009", rule: "A query needs at least one search term." },
  { code: "S010", rule: "A query cannot consist only of excluded terms." },
  { code: "S011", rule: "A negated term cannot be an alternative of OR." },
  { code: "S012", rule: "'files' alone does not restrict the search (warning)." },
];
