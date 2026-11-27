from dataclasses import dataclass
from enum import Enum


class TokenKind(str, Enum):
    ACTION = "ACTION"
    TARGET = "TARGET"
    LANGUAGE = "LANGUAGE"
    RELATION = "RELATION"
    LIMIT = "LIMIT"
    FIELD = "FIELD"
    COLON = "COLON"
    OR = "OR"
    AND = "AND"
    NOT = "NOT"
    MINUS = "MINUS"
    LPAREN = "LPAREN"
    RPAREN = "RPAREN"
    NUMBER = "NUMBER"
    WORD = "WORD"
    PHRASE = "PHRASE"
    EOF = "EOF"


@dataclass(frozen=True)
class Span:
    start: int
    end: int

    def to_dict(self) -> dict[str, int]:
        return {"start": self.start, "end": self.end}


@dataclass(frozen=True)
class Token:
    kind: TokenKind
    value: str
    lexeme: str
    span: Span
    line: int
    column: int

    @property
    def position(self) -> int:
        return self.span.start

    def to_dict(self) -> dict[str, object]:
        return {
            "kind": self.kind.value,
            "value": self.value,
            "lexeme": self.lexeme,
            "span": self.span.to_dict(),
            "line": self.line,
            "column": self.column,
        }
