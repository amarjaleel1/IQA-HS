"""Tokenizer and recursive-descent parser for arithmetic expressions."""
import re

TOKEN = re.compile(r"\s*(?:(\d+\.?\d*)|(.))")


def tokenize(source: str) -> list[str]:
    """Split an expression such as '3 + 4 * (2 - 1)' into number and operator tokens."""
    return [number or op for number, op in TOKEN.findall(source) if number or op.strip()]


class Parser:
    """Grammar: expr = term {('+'|'-') term}; term = factor {('*'|'/') factor}."""

    def __init__(self, tokens: list[str]) -> None:
        self.tokens, self.pos = tokens, 0

    def expr(self) -> float:
        value = self.term()
        while self.pos < len(self.tokens) and self.tokens[self.pos] in "+-":
            op = self.tokens[self.pos]; self.pos += 1
            value = value + self.term() if op == "+" else value - self.term()
        return value

    def term(self) -> float:
        value = self.factor()
        while self.pos < len(self.tokens) and self.tokens[self.pos] in "*/":
            op = self.tokens[self.pos]; self.pos += 1
            value = value * self.factor() if op == "*" else value / self.factor()
        return value

    def factor(self) -> float:
        token = self.tokens[self.pos]; self.pos += 1
        if token == "(":
            value = self.expr(); self.pos += 1
            return value
        return float(token)
