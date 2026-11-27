import time
from dataclasses import dataclass, field

from .ast_nodes import QueryAST
from .codegen import generate, to_websearch
from .errors import CompilerError, Diagnostic, LexicalError, ParseError, SemanticError, make_diagnostic
from .ir import QueryIR, SearchIR, lower
from .lexer import scan
from .optimizer import Rewrite, optimize
from .parser import parse_tokens
from .semantic import SemanticModel, analyze
from .tokens import Span, Token


@dataclass
class CompilationResult:
    source: str
    tokens: list[Token]
    ast: QueryAST
    semantic: SemanticModel
    search_ir: SearchIR
    optimized_search_ir: SearchIR
    rewrites: list[Rewrite]
    plan: QueryIR  # code generated from the optimised IR; executed by the local engine
    diagnostics: list[Diagnostic] = field(default_factory=list)
    stage_ms: dict[str, float] = field(default_factory=dict)

    @property
    def optimized_ir(self) -> QueryIR:
        """Backwards-compatible name for the generated retrieval plan."""
        return self.plan

    @property
    def websearch_query(self) -> str:
        """PostgreSQL websearch_to_tsquery text the web app would send (parity checks)."""
        return to_websearch(self.optimized_search_ir.predicate)


def _errors(diagnostics: list[Diagnostic]) -> bool:
    return any(d.severity == "error" for d in diagnostics)


def compile_query(
    source_text: str,
    ui_filters: dict[str, str | None] | None = None,
    page_size: int | None = None,
) -> CompilationResult:
    """lexer → parser → semantic analysis → IR → optimiser → code generation.

    Raises LexicalError / ParseError / SemanticError carrying every diagnostic of the
    failing stage (the same stop-at-first-failing-stage rule as the TypeScript driver).
    """
    if not isinstance(source_text, str):
        raise LexicalError([make_diagnostic("", "L000", "error", "lexer", "Query must be text.", Span(0, 0))])
    timings: dict[str, float] = {}
    diagnostics: list[Diagnostic] = []

    t0 = time.perf_counter()
    tokens, lex_diags = scan(source_text)
    timings["lexer"] = (time.perf_counter() - t0) * 1000
    diagnostics += lex_diags
    if _errors(diagnostics):
        raise LexicalError(diagnostics)

    t0 = time.perf_counter()
    ast, parse_diags = parse_tokens(tokens, source_text)
    timings["parser"] = (time.perf_counter() - t0) * 1000
    diagnostics += parse_diags
    if _errors(diagnostics):
        raise ParseError(diagnostics)

    t0 = time.perf_counter()
    model, sem_diags = analyze(ast, source_text, ui_filters, page_size)
    timings["semantic"] = (time.perf_counter() - t0) * 1000
    diagnostics += sem_diags
    if model is None or _errors(diagnostics):
        raise SemanticError(diagnostics)

    t0 = time.perf_counter()
    search_ir = lower(model)
    optimized, rewrites, warnings = optimize(search_ir)
    timings["optimizer"] = (time.perf_counter() - t0) * 1000
    for w in warnings:
        diagnostics.append(
            make_diagnostic(source_text, w["code"], "warning", "optimizer", w["message"], Span(0, len(source_text)))
        )

    t0 = time.perf_counter()
    plan = generate(optimized)  # code generation consumes the optimiser's output only
    timings["codegen"] = (time.perf_counter() - t0) * 1000

    return CompilationResult(
        source=source_text,
        tokens=tokens,
        ast=ast,
        semantic=model,
        search_ir=search_ir,
        optimized_search_ir=optimized,
        rewrites=rewrites,
        plan=plan,
        diagnostics=diagnostics,
        stage_ms=timings,
    )


__all__ = ["CompilationResult", "CompilerError", "compile_query"]
