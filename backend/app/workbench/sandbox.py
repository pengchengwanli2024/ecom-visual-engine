"""代码节点只接受一条 return 表达式，不调用函数、不访问网络。"""

from __future__ import annotations

import re
from typing import Any


class CodeRejected(ValueError):
    pass


class _Parser:
    def __init__(self, source: str) -> None:
        self.source = source
        self.index = 0
        self.depth = 0

    def parse(self, data: dict) -> Any:
        text = self.source.strip()
        if text.endswith(";"):
            text = text[:-1].rstrip()
        if not text.startswith("return "):
            raise CodeRejected("代码节点只接受一条 return 表达式")
        self.source = text[len("return ") :]
        value = self._eval(self._expr(), data)
        self._skip()
        if self.index < len(self.source):
            raise CodeRejected("return 后面还有无法识别的内容")
        return value

    def _expr(self) -> Any:
        self.depth += 1
        if self.depth > 16:
            raise CodeRejected("表达式嵌套过深")
        try:
            left = self._primary()
            self._skip()
            if self.index < len(self.source) and self.source[self.index] == "+":
                self.index += 1
                right = self._expr()
                return ("add", left, right)
            return left
        finally:
            self.depth -= 1

    def _primary(self) -> Any:
        self._skip()
        if self.index >= len(self.source):
            raise CodeRejected("表达式不完整")
        char = self.source[self.index]
        if char == "{":
            return self._object()
        if char == "[":
            return self._array()
        if char in {'"', "'"}:
            return ("lit", self._string())
        if char == "(":
            self.index += 1
            inner = self._expr()
            self._skip()
            if self.index >= len(self.source) or self.source[self.index] != ")":
                raise CodeRejected("括号没有闭合")
            self.index += 1
            return inner
        if char.isdigit() or (char == "-" and self._peek_digit()):
            return ("lit", self._number())
        if char.isalpha() or char == "_":
            word = self._word()
            if word in {"true", "false", "null"}:
                return ("lit", {"true": True, "false": False, "null": None}[word])
            self._skip()
            if self.index < len(self.source) and self.source[self.index] == "(":
                raise CodeRejected("不能调用函数")
            if word != "input":
                raise CodeRejected("只能读取 input")
            if self.index < len(self.source) and self.source[self.index] == ".":
                self.index += 1
                name = self._word()
                if not name.replace("_", "").isalnum():
                    raise CodeRejected("字段名无效")
                return ("member", name)
            return ("input",)
        raise CodeRejected("有无法识别的符号")

    def _object(self) -> Any:
        self.index += 1
        fields: list[Any] = []
        self._skip()
        if self.index < len(self.source) and self.source[self.index] == "}":
            self.index += 1
            return ("object", fields)
        while True:
            self._skip()
            if self.source.startswith("...", self.index):
                self.index += 3
                self._skip()
                if not self.source.startswith("input", self.index):
                    raise CodeRejected("只能展开 input")
                self.index += len("input")
                fields.append(("spread",))
            else:
                key = self._key()
                self._skip()
                if self.index >= len(self.source) or self.source[self.index] != ":":
                    raise CodeRejected("对象字段缺少冒号")
                self.index += 1
                fields.append(("field", key, self._expr()))
            self._skip()
            if self.index >= len(self.source):
                raise CodeRejected("对象没有闭合")
            if self.source[self.index] == ",":
                self.index += 1
                self._skip()
                if self.index < len(self.source) and self.source[self.index] == "}":
                    self.index += 1
                    return ("object", fields)
                continue
            if self.source[self.index] == "}":
                self.index += 1
                return ("object", fields)
            raise CodeRejected("对象字段没有分开")

    def _array(self) -> Any:
        self.index += 1
        items: list[Any] = []
        self._skip()
        if self.index < len(self.source) and self.source[self.index] == "]":
            self.index += 1
            return ("array", items)
        while True:
            items.append(self._expr())
            self._skip()
            if self.index >= len(self.source):
                raise CodeRejected("数组没有闭合")
            if self.source[self.index] == ",":
                self.index += 1
                continue
            if self.source[self.index] == "]":
                self.index += 1
                return ("array", items)
            raise CodeRejected("数组元素没有分开")

    def _key(self) -> str:
        self._skip()
        if self.index < len(self.source) and self.source[self.index] in {'"', "'"}:
            return self._string()
        return self._word()

    def _word(self) -> str:
        self._skip()
        start = self.index
        while self.index < len(self.source) and (self.source[self.index].isalnum() or self.source[self.index] == "_"):
            self.index += 1
        if start == self.index:
            raise CodeRejected("缺少名称")
        return self.source[start : self.index]

    def _string(self) -> str:
        quote = self.source[self.index]
        self.index += 1
        chars: list[str] = []
        while self.index < len(self.source):
            char = self.source[self.index]
            self.index += 1
            if char == quote:
                return "".join(chars)
            if char == "\\":
                if self.index >= len(self.source):
                    break
                escaped = self.source[self.index]
                self.index += 1
                chars.append({"n": "\n", "t": "\t", '"': '"', "'": "'", "\\": "\\"}.get(escaped, escaped))
                continue
            chars.append(char)
        raise CodeRejected("字符串没有闭合")

    def _number(self) -> int | float:
        start = self.index
        if self.source[self.index] == "-":
            self.index += 1
        while self.index < len(self.source) and self.source[self.index].isdigit():
            self.index += 1
        if self.index < len(self.source) and self.source[self.index] == ".":
            self.index += 1
            while self.index < len(self.source) and self.source[self.index].isdigit():
                self.index += 1
            return float(self.source[start : self.index])
        return int(self.source[start : self.index])

    def _peek_digit(self) -> bool:
        nxt = self.index + 1
        return nxt < len(self.source) and self.source[nxt].isdigit()

    def _skip(self) -> None:
        while self.index < len(self.source) and self.source[self.index] in " \t\r\n":
            self.index += 1

    def _eval(self, node: Any, data: dict) -> Any:
        kind = node[0]
        if kind == "lit":
            return node[1]
        if kind == "input":
            return dict(data)
        if kind == "member":
            return data.get(node[1])
        if kind == "add":
            left = self._eval(node[1], data)
            right = self._eval(node[2], data)
            if isinstance(left, str) or isinstance(right, str):
                return f"{left}{right}"
            if isinstance(left, (int, float)) and isinstance(right, (int, float)):
                return left + right
            raise CodeRejected("加号两侧需要是文字或数字")
        if kind == "array":
            return [self._eval(item, data) for item in node[1]]
        if kind == "object":
            merged: dict[str, Any] = {}
            for field in node[1]:
                if field[0] == "spread":
                    merged.update(data)
                else:
                    merged[field[1]] = self._eval(field[2], data)
            return merged
        raise CodeRejected("表达式无效")


def run_return_expression(code: str, data: dict) -> Any:
    if len(code) > 2000:
        raise CodeRejected("代码超过 2000 个字符")
    lowered = code.lower()
    if re.search(r"\b(eval|function|window|process|global|import)\b", lowered) or "=>" in code or "__" in code:
        raise CodeRejected("这段代码不在允许的表达式范围内")
    if not isinstance(data, dict):
        data = {}
    return _Parser(code).parse(data)
