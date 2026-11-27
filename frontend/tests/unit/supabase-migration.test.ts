import { describe, expect, it } from "vitest";
import {
  chunkProseText,
  chunkSourceCode,
  splitIdentifier,
  searchableCode,
} from "@/lib/chunking/chunker";
import { getFileExtension, isCodeFile } from "@/lib/extractors/client-extractors";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { compile } from "@/lib/compiler";
import { lex } from "@/lib/compiler/lexer";
import { parse } from "@/lib/compiler/parser";

describe("Supabase-Only Migration Unit Tests", () => {
  describe("AT-01 & AT-02: Compiler Tokenizer & Parser", () => {
    it("tokenizes query with action, language, target and limit", () => {
      const { tokens } = lex('find Python functions with "csv reader" limit 5');
      const kinds = tokens.map((t) => t.kind);
      expect(kinds).toEqual(["ACTION", "LANGUAGE", "TARGET", "RELATION", "PHRASE", "LIMIT", "NUMBER", "EOF"]);
    });

    it("parses tokens into a QueryNode AST", () => {
      const source = 'find Python functions with "csv reader" limit 5';
      const { ast, diagnostics } = parse(lex(source).tokens, source);
      expect(diagnostics).toEqual([]);
      expect(ast.action?.value).toBe("find");
      expect(ast.targets.map((t) => t.value)).toEqual(["function"]);
      expect(ast.languages.map((l) => l.value)).toEqual(["python"]);
      expect(ast.body).toEqual([{ kind: "Phrase", text: "csv reader", span: { start: 27, end: 39 } }]);
      expect(ast.limits[0].value).toBe(5);
    });

    it("compiles a query into RPC arguments without network calls", () => {
      const c = compile("Search Java classes that implement authentication");
      expect(c.ok).toBe(true);
      expect(c.output?.args).toMatchObject({ filter_language: "java", filter_symbol: "class", query_text: "implement authentication" });
    });
  });

  describe("AT-06 & AT-08: Chunking & Identifier Splitting", () => {
    it("splits camelCase and snake_case identifiers correctly", () => {
      expect(splitIdentifier("AuthService")).toBe("Auth Service");
      expect(splitIdentifier("get_user_profile")).toBe("get user profile");
      expect(splitIdentifier("HttpRequestHandler")).toBe("Http Request Handler");
    });

    it("builds searchable code text with symbol name and identifiers", () => {
      const result = searchableCode(
        "verifyToken",
        "def verifyToken(token: str) -> bool",
        "Validates incoming JWT token",
        ["token", "jwt", "secretKey"],
        "return jwt.verify(token, secretKey)"
      );
      expect(result).toContain("verifyToken");
      expect(result).toContain("verify Token");
      expect(result).toContain("secret Key");
    });

    it("chunks prose text into bounded word windows", () => {
      const text = Array(300).fill("word").join(" ");
      const chunks = chunkProseText(text, 1, 180, 30);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks[0].sourceKind).toBe("document");
      expect(chunks[0].pageNumber).toBe(1);
    });

    it("chunks source code with line ranges and symbol identification", () => {
      const samplePython = `
class AuthService:
    def authenticate(self, username, password):
        return username == "admin" and password == "secret"
      `;
      const chunks = chunkSourceCode(samplePython, "auth.py", "python");
      expect(chunks.length).toBe(1);
      expect(chunks[0].sourceKind).toBe("code");
      expect(chunks[0].symbolName).toBe("AuthService");
      expect(chunks[0].symbolKind).toBe("class");
      expect(chunks[0].language).toBe("python");
      expect(chunks[0].lineStart).toBe(1);
    });
  });

  describe("File Extension Classification", () => {
    it("classifies code extensions and document extensions accurately", () => {
      expect(getFileExtension("main.py")).toBe("py");
      expect(isCodeFile("main.py")).toBe(true);
      expect(isCodeFile("Service.java")).toBe(true);
      expect(isCodeFile("App.tsx")).toBe(true);
      expect(isCodeFile("report.docx")).toBe(false);
      expect(isCodeFile("manual.pdf")).toBe(false);
      expect(isCodeFile("notes.txt")).toBe(false);
    });
  });

  describe("Supabase Client Configuration Guard", () => {
    it("isSupabaseConfigured returns boolean without throwing", () => {
      const configured = isSupabaseConfigured();
      expect(typeof configured).toBe("boolean");
    });
  });
});
