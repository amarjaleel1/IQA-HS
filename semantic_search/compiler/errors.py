from dataclasses import dataclass

from .tokens import Span


@dataclass(frozen=True)
class Diagnostic:
    code: str
    severity: str  # "error" | "warning"
    stage: str  # lexer | parser | semantic | optimizer | codegen
    message: str
    span: Span
    line: int
    column: int
    hint: str | None = None

    def to_dict(self) -> dict[str, object]:
        data: dict[str, object] = {
            "code": self.code,
            "severity": self.severity,
            "stage": self.stage,
            "message": self.message,
            "span": self.span.to_dict(),
            "line": self.line,
            "column": self.column,
        }
        if self.hint:
            data["hint"] = self.hint
        return data

    def __str__(self) -> str:
        hint = f" {self.hint}" if self.hint else ""
        return f"{self.code} at line {self.line}, column {self.column}: {self.message}{hint}"


def position_of(source: str, offset: int) -> tuple[int, int]:
    line, line_start = 1, 0
    for index, character in enumerate(source[:offset]):
        if character == "\n":
            line += 1
            line_start = index + 1
    return line, offset - line_start + 1


def make_diagnostic(
    source: str,
    code: str,
    severity: str,
    stage: str,
    message: str,
    span: Span,
    hint: str | None = None,
) -> Diagnostic:
    line, column = position_of(source, span.start)
    return Diagnostic(code, severity, stage, message, span, line, column, hint)


class CompilerError(Exception):
    """Base class for expected query compilation errors; carries every diagnostic."""

    def __init__(self, diagnostics: list[Diagnostic]) -> None:
        self.diagnostics: list[Diagnostic] = list(diagnostics)
        errors = [d for d in self.diagnostics if d.severity == "error"]
        super().__init__("; ".join(str(d) for d in errors) or "Query compilation failed.")


class LexicalError(CompilerError):
    pass


class ParseError(CompilerError):
    pass


class SemanticError(CompilerError):
    pass
