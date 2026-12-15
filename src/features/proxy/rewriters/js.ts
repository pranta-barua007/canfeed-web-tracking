import type { RewriteResult } from "../types";
import {
  buildProxyUrl,
  escapeJsonForScript,
  isAlreadyProxied,
  safeResolveUrl,
} from "../url";

type RewriteJsOptions = {
  baseUrl: URL;
  proxyOrigin: string;
};

type TokenKind =
  | "ident"
  | "string"
  | "number"
  | "regex"
  | "template"
  | "punct"
  | "eof";

type Token = {
  kind: TokenKind;
  start: number;
  end: number;
  text: string;
};

const JS_CONTENT_TYPE = "application/javascript; charset=utf-8";

const REGEX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "yield",
  "await",
  "in",
  "instanceof",
  "of",
  "new",
  "else",
  "do",
  "export",
  "default",
]);

const CONTROL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  "if",
  "while",
  "for",
  "with",
]);

export function isRewritableModuleSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("/") ||
    /^https?:\/\//i.test(specifier)
  );
}

function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isWhitespace(ch: string): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f" ||
    ch === "\v" ||
    ch === "\u00a0" ||
    ch === "\ufeff" ||
    ch === "\u2028" ||
    ch === "\u2029"
  );
}

function isLineTerminator(ch: string): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

function decodeJsStringLiteral(rawToken: string): string | null {
  if (rawToken.length < 2) {
    return null;
  }
  const quote = rawToken[0];
  if (quote !== '"' && quote !== "'") {
    return null;
  }
  const inner = rawToken.slice(1, -1);
  if (!inner.includes("\\")) {
    return inner;
  }

  let result = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      result += ch;
      continue;
    }
    i++;
    if (i >= inner.length) {
      return null;
    }
    const esc = inner[i];
    if (esc === "\n" || esc === "\u2028" || esc === "\u2029") {
      continue;
    }
    if (esc === "\r") {
      if (inner[i + 1] === "\n") {
        i++;
      }
      continue;
    }
    switch (esc) {
      case "n":
        result += "\n";
        break;
      case "r":
        result += "\r";
        break;
      case "t":
        result += "\t";
        break;
      case "b":
        result += "\b";
        break;
      case "f":
        result += "\f";
        break;
      case "v":
        result += "\v";
        break;
      case "0":
        result += "\0";
        break;
      case "\\":
        result += "\\";
        break;
      case "'":
        result += "'";
        break;
      case '"':
        result += '"';
        break;
      case "x": {
        const hex = inner.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          return null;
        }
        result += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        break;
      }
      case "u": {
        if (inner[i + 1] === "{") {
          const close = inner.indexOf("}", i + 2);
          if (close === -1) {
            return null;
          }
          const hex = inner.slice(i + 2, close);
          if (!/^[0-9a-fA-F]+$/.test(hex)) {
            return null;
          }
          const codePoint = parseInt(hex, 16);
          if (codePoint > 0x10ffff) {
            return null;
          }
          result += String.fromCodePoint(codePoint);
          i = close;
        } else {
          const hex = inner.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return null;
          }
          result += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        }
        break;
      }
      default:
        result += esc;
    }
  }

  return result;
}

function encodeJsStringLiteral(value: string, quote: '"' | "'"): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  if (quote === "'") {
    return `'${escaped.replace(/'/g, "\\'")}'`;
  }
  return `"${escaped.replace(/"/g, '\\"')}"`;
}

class JsLexer {
  private readonly code: string;
  private pos = 0;
  private canStartRegex = true;
  private prevIdentIsControl = false;
  private prevWasMemberDot = false;
  private readonly parenIsControlStack: boolean[] = [];
  private readonly templateBraceStack: number[] = [];
  private readonly buffer: Token[] = [];

  constructor(code: string) {
    this.code = code;
    if (code.startsWith("#!")) {
      while (this.pos < code.length && !isLineTerminator(code[this.pos])) {
        this.pos++;
      }
    }
  }

  next(): Token {
    const buffered = this.buffer.shift();
    if (buffered !== undefined) {
      return buffered;
    }
    return this.readToken();
  }

  peek(offset = 0): Token {
    while (this.buffer.length <= offset) {
      this.buffer.push(this.readToken());
    }
    return this.buffer[offset];
  }

  private skipTrivia(): void {
    const code = this.code;
    while (this.pos < code.length) {
      const ch = code[this.pos];
      if (isWhitespace(ch)) {
        this.pos++;
        continue;
      }
      if (ch === "/" && code[this.pos + 1] === "/") {
        this.pos += 2;
        while (this.pos < code.length && !isLineTerminator(code[this.pos])) {
          this.pos++;
        }
        continue;
      }
      if (ch === "/" && code[this.pos + 1] === "*") {
        const close = code.indexOf("*/", this.pos + 2);
        this.pos = close === -1 ? code.length : close + 2;
        continue;
      }
      break;
    }
  }

  private scanString(quote: string): Token {
    const start = this.pos;
    const code = this.code;
    this.pos++;
    while (this.pos < code.length) {
      const ch = code[this.pos];
      if (ch === "\\") {
        if (code[this.pos + 1] === "\r" && code[this.pos + 2] === "\n") {
          this.pos = Math.min(this.pos + 3, code.length);
        } else {
          this.pos = Math.min(this.pos + 2, code.length);
        }
        continue;
      }
      if (ch === quote) {
        this.pos++;
        break;
      }
      if (ch === "\n" || ch === "\r") {
        break;
      }
      this.pos++;
    }
    this.canStartRegex = false;
    this.prevIdentIsControl = false;
    this.prevWasMemberDot = false;
    return {
      kind: "string",
      start,
      end: this.pos,
      text: code.slice(start, this.pos),
    };
  }

  private scanTemplate(start: number): Token {
    const code = this.code;
    while (this.pos < code.length) {
      const ch = code[this.pos];
      if (ch === "\\") {
        if (code[this.pos + 1] === "\r" && code[this.pos + 2] === "\n") {
          this.pos = Math.min(this.pos + 3, code.length);
        } else {
          this.pos = Math.min(this.pos + 2, code.length);
        }
        continue;
      }
      if (ch === "`") {
        this.pos++;
        this.canStartRegex = false;
        this.prevIdentIsControl = false;
        this.prevWasMemberDot = false;
        return {
          kind: "template",
          start,
          end: this.pos,
          text: code.slice(start, this.pos),
        };
      }
      if (ch === "$" && code[this.pos + 1] === "{") {
        this.pos += 2;
        this.templateBraceStack.push(0);
        this.canStartRegex = true;
        this.prevIdentIsControl = false;
        this.prevWasMemberDot = false;
        return {
          kind: "template",
          start,
          end: this.pos,
          text: code.slice(start, this.pos),
        };
      }
      this.pos++;
    }
    this.canStartRegex = false;
    this.prevIdentIsControl = false;
    this.prevWasMemberDot = false;
    return {
      kind: "template",
      start,
      end: this.pos,
      text: code.slice(start, this.pos),
    };
  }

  private scanRegex(): Token {
    const start = this.pos;
    const code = this.code;
    this.pos++;
    let inCharClass = false;
    while (this.pos < code.length) {
      const ch = code[this.pos];
      if (ch === "\\") {
        if (
          this.pos + 1 < code.length &&
          !isLineTerminator(code[this.pos + 1])
        ) {
          this.pos += 2;
          continue;
        }
        break;
      }
      if (isLineTerminator(ch)) {
        break;
      }
      if (ch === "[") {
        inCharClass = true;
        this.pos++;
        continue;
      }
      if (ch === "]") {
        inCharClass = false;
        this.pos++;
        continue;
      }
      if (ch === "/" && !inCharClass) {
        this.pos++;
        while (
          this.pos < code.length &&
          isIdentPart(code.charCodeAt(this.pos))
        ) {
          this.pos++;
        }
        break;
      }
      this.pos++;
    }
    this.canStartRegex = false;
    this.prevIdentIsControl = false;
    this.prevWasMemberDot = false;
    return {
      kind: "regex",
      start,
      end: this.pos,
      text: code.slice(start, this.pos),
    };
  }

  private scanNumber(): Token {
    const start = this.pos;
    const code = this.code;
    if (
      code[this.pos] === "0" &&
      (code[this.pos + 1] === "x" ||
        code[this.pos + 1] === "X" ||
        code[this.pos + 1] === "b" ||
        code[this.pos + 1] === "B" ||
        code[this.pos + 1] === "o" ||
        code[this.pos + 1] === "O")
    ) {
      this.pos += 2;
      while (
        this.pos < code.length &&
        /[0-9a-fA-F_]/.test(code[this.pos])
      ) {
        this.pos++;
      }
    } else {
      while (
        this.pos < code.length &&
        (isDigit(code.charCodeAt(this.pos)) || code[this.pos] === "_")
      ) {
        this.pos++;
      }
      if (code[this.pos] === ".") {
        this.pos++;
        while (
          this.pos < code.length &&
          (isDigit(code.charCodeAt(this.pos)) || code[this.pos] === "_")
        ) {
          this.pos++;
        }
      }
      if (code[this.pos] === "e" || code[this.pos] === "E") {
        this.pos++;
        if (code[this.pos] === "+" || code[this.pos] === "-") {
          this.pos++;
        }
        while (
          this.pos < code.length &&
          (isDigit(code.charCodeAt(this.pos)) || code[this.pos] === "_")
        ) {
          this.pos++;
        }
      }
    }
    if (code[this.pos] === "n") {
      this.pos++;
    }
    this.canStartRegex = false;
    this.prevIdentIsControl = false;
    this.prevWasMemberDot = false;
    return {
      kind: "number",
      start,
      end: this.pos,
      text: code.slice(start, this.pos),
    };
  }

  private readToken(): Token {
    this.skipTrivia();
    const code = this.code;
    if (this.pos >= code.length) {
      return { kind: "eof", start: code.length, end: code.length, text: "" };
    }

    const start = this.pos;
    const ch = code[this.pos];
    const charCode = code.charCodeAt(this.pos);

    if (ch === '"' || ch === "'") {
      return this.scanString(ch);
    }

    if (ch === "`") {
      this.pos++;
      return this.scanTemplate(start);
    }

    if (ch === "/" && this.canStartRegex) {
      return this.scanRegex();
    }

    if (isDigit(charCode) || (ch === "." && isDigit(code.charCodeAt(this.pos + 1)))) {
      return this.scanNumber();
    }

    if (isIdentStart(charCode)) {
      this.pos++;
      while (this.pos < code.length && isIdentPart(code.charCodeAt(this.pos))) {
        this.pos++;
      }
      const text = code.slice(start, this.pos);
      const isProperty = this.prevWasMemberDot;
      this.canStartRegex = !isProperty && REGEX_PREFIX_KEYWORDS.has(text);
      this.prevIdentIsControl = !isProperty && CONTROL_FLOW_KEYWORDS.has(text);
      this.prevWasMemberDot = false;
      return { kind: "ident", start, end: this.pos, text };
    }

    if (ch === "}" && this.templateBraceStack.length > 0) {
      const topIndex = this.templateBraceStack.length - 1;
      if (this.templateBraceStack[topIndex] === 0) {
        this.templateBraceStack.pop();
        this.pos++;
        return this.scanTemplate(start);
      }
      this.templateBraceStack[topIndex]--;
    } else if (ch === "{" && this.templateBraceStack.length > 0) {
      this.templateBraceStack[this.templateBraceStack.length - 1]++;
    }

    let punctText = ch;
    if (ch === "?" && code[this.pos + 1] === "." && !isDigit(code.charCodeAt(this.pos + 2))) {
      punctText = "?.";
    } else if (
      (ch === "+" && code[this.pos + 1] === "+") ||
      (ch === "-" && code[this.pos + 1] === "-") ||
      (ch === "=" && code[this.pos + 1] === ">")
    ) {
      punctText = code.slice(this.pos, this.pos + 2);
    }
    this.pos += punctText.length;

    if (punctText === "(") {
      this.parenIsControlStack.push(this.prevIdentIsControl);
      this.canStartRegex = true;
    } else if (punctText === ")") {
      const wasControl = this.parenIsControlStack.pop() ?? false;
      this.canStartRegex = wasControl;
    } else if (
      punctText === "]" ||
      punctText === "++" ||
      punctText === "--" ||
      punctText === "." ||
      punctText === "?."
    ) {
      this.canStartRegex = false;
    } else {
      this.canStartRegex = true;
    }

    this.prevIdentIsControl = false;
    this.prevWasMemberDot = punctText === "." || punctText === "?.";
    return { kind: "punct", start, end: this.pos, text: punctText };
  }
}

type Edit = {
  start: number;
  end: number;
  replacement: string;
};

function maybeBuildReplacement(
  stringToken: Token,
  baseUrl: URL,
  proxyOrigin: string
): Edit | null {
  const quote = stringToken.text[0];
  if (quote !== '"' && quote !== "'") {
    return null;
  }
  const decoded = decodeJsStringLiteral(stringToken.text);
  if (
    decoded === null ||
    !isRewritableModuleSpecifier(decoded) ||
    isAlreadyProxied(decoded, proxyOrigin)
  ) {
    return null;
  }
  const resolved = safeResolveUrl(decoded, baseUrl);
  if (resolved === null) {
    return null;
  }
  const proxied = buildProxyUrl(resolved, proxyOrigin, "script");
  return {
    start: stringToken.start,
    end: stringToken.end,
    replacement: encodeJsStringLiteral(proxied, quote),
  };
}

function consumeBalancedBraces(lexer: JsLexer): boolean {
  let depth = 1;
  while (depth > 0) {
    const tok = lexer.next();
    if (tok.kind === "eof") {
      return false;
    }
    if (tok.kind === "punct") {
      if (tok.text === "{") {
        depth++;
      } else if (tok.text === "}") {
        depth--;
      }
    }
  }
  return true;
}

function matchImportStatementSpecifier(lexer: JsLexer): Token | null {
  const first = lexer.peek(0);

  if (first.kind === "string") {
    return lexer.next();
  }

  if (first.kind === "punct" && first.text === "(") {
    const arg = lexer.peek(1);
    const afterArg = lexer.peek(2);
    if (
      arg.kind === "string" &&
      afterArg.kind === "punct" &&
      (afterArg.text === ")" || afterArg.text === ",")
    ) {
      lexer.next();
      return lexer.next();
    }
    return null;
  }

  if (first.kind === "punct" && first.text === ".") {
    return null;
  }

  if (
    !(
      first.kind === "ident" ||
      (first.kind === "punct" && (first.text === "*" || first.text === "{"))
    )
  ) {
    return null;
  }

  while (true) {
    const next = lexer.peek(0);
    if (next.kind === "eof") {
      return null;
    }
    if (
      next.kind === "ident" &&
      next.text === "from" &&
      lexer.peek(1).kind === "string"
    ) {
      lexer.next();
      return lexer.next();
    }
    if (next.kind === "punct" && next.text === "{") {
      lexer.next();
      if (!consumeBalancedBraces(lexer)) {
        return null;
      }
      continue;
    }
    if (
      next.kind === "ident" ||
      (next.kind === "punct" && (next.text === "*" || next.text === ","))
    ) {
      lexer.next();
      continue;
    }
    return null;
  }
}

function matchExportFromSpecifier(lexer: JsLexer): Token | null {
  const first = lexer.peek(0);

  if (first.kind === "punct" && first.text === "*") {
    lexer.next();
    const afterStar = lexer.peek(0);
    if (afterStar.kind === "ident" && afterStar.text === "as") {
      lexer.next();
      const alias = lexer.peek(0);
      if (alias.kind !== "ident" && alias.kind !== "string") {
        return null;
      }
      lexer.next();
    }
    const fromTok = lexer.peek(0);
    if (
      fromTok.kind === "ident" &&
      fromTok.text === "from" &&
      lexer.peek(1).kind === "string"
    ) {
      lexer.next();
      return lexer.next();
    }
    return null;
  }

  if (first.kind === "punct" && first.text === "{") {
    lexer.next();
    if (!consumeBalancedBraces(lexer)) {
      return null;
    }
    const fromTok = lexer.peek(0);
    if (
      fromTok.kind === "ident" &&
      fromTok.text === "from" &&
      lexer.peek(1).kind === "string"
    ) {
      lexer.next();
      return lexer.next();
    }
    return null;
  }

  return null;
}

export function rewriteJs(
  code: string,
  options: RewriteJsOptions
): RewriteResult {
  const start = performance.now();
  const { baseUrl, proxyOrigin } = options;

  const lexer = new JsLexer(code);
  const edits: Edit[] = [];
  let prevToken: Token | null = null;

  while (true) {
    const token = lexer.next();
    if (token.kind === "eof") {
      break;
    }

    const isPropertyAccess =
      prevToken !== null &&
      prevToken.kind === "punct" &&
      (prevToken.text === "." || prevToken.text === "?.");

    if (!isPropertyAccess && token.kind === "ident") {
      if (token.text === "import") {
        const specToken = matchImportStatementSpecifier(lexer);
        if (specToken !== null) {
          const edit = maybeBuildReplacement(specToken, baseUrl, proxyOrigin);
          if (edit !== null) {
            edits.push(edit);
          }
          prevToken = specToken;
          continue;
        }
      } else if (token.text === "export") {
        const specToken = matchExportFromSpecifier(lexer);
        if (specToken !== null) {
          const edit = maybeBuildReplacement(specToken, baseUrl, proxyOrigin);
          if (edit !== null) {
            edits.push(edit);
          }
          prevToken = specToken;
          continue;
        }
      }
    }

    prevToken = token;
  }

  if (edits.length === 0) {
    return {
      body: code,
      contentType: JS_CONTENT_TYPE,
      rewriteMs: performance.now() - start,
      rewrittenUrls: 0,
      offloadedUrls: 0,
    };
  }

  const parts: string[] = [];
  let lastIndex = 0;
  for (const edit of edits) {
    parts.push(code.slice(lastIndex, edit.start), edit.replacement);
    lastIndex = edit.end;
  }
  parts.push(code.slice(lastIndex));

  return {
    body: parts.join(""),
    contentType: JS_CONTENT_TYPE,
    rewriteMs: performance.now() - start,
    rewrittenUrls: edits.length,
    offloadedUrls: 0,
  };
}

export function buildScriptErrorFallback(
  targetUrl: string,
  status: number
): string {
  const safeStatus = Number.isFinite(status) ? Math.trunc(status) : 0;
  const safeUrl = escapeJsonForScript(targetUrl);
  return `console.warn("[canfeed-proxy] Script failed to load", { url: ${safeUrl}, status: ${safeStatus} });`;
}
