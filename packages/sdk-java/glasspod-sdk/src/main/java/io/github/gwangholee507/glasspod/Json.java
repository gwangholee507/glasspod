package io.github.gwangholee507.glasspod;

import java.lang.reflect.Array;
import java.time.temporal.TemporalAccessor;
import java.time.temporal.TemporalAmount;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 프로토콜에 필요한 만큼의 JSON 작성기와 해석기입니다. 라이브러리를 쓰지 않는 이유는 docs/guides/T31.md 결정 4입니다.
 * 메시지 모양의 기준은 packages/protocol/schema/이고, 계약 테스트가 SDK가 만드는 메시지를 그 스키마로 검증합니다.
 */
final class Json {
  /** 이미 JSON인 글을 그대로 넣습니다. */
  record Raw(String text) {}

  // 순환 참조는 깊이로 걸립니다.
  private static final int MAX_DEPTH = 32;

  private Json() {}

  static String write(Object value) {
    return write(value, Integer.MAX_VALUE);
  }

  /** maxChars를 넘거나 JSON으로 바꿀 수 없는 값이면 IllegalArgumentException입니다. */
  static String write(Object value, int maxChars) {
    StringBuilder out = new StringBuilder();
    append(out, value, 0, maxChars);
    return out.toString();
  }

  private static void append(StringBuilder out, Object value, int depth, int maxChars) {
    if (depth > MAX_DEPTH) {
      throw new IllegalArgumentException("too deeply nested or circular");
    }
    if (value == null) {
      out.append("null");
    } else if (value instanceof Raw raw) {
      out.append(raw.text());
    } else if (value instanceof CharSequence
        || value instanceof Character
        || value instanceof Enum<?>
        || value instanceof UUID
        || value instanceof TemporalAccessor
        || value instanceof TemporalAmount) {
      quote(out, value.toString(), maxChars);
    } else if (value instanceof Boolean) {
      out.append(value);
    } else if (value instanceof Double || value instanceof Float) {
      double number = ((Number) value).doubleValue();
      // JSON에는 NaN과 Infinity가 없습니다.
      out.append(Double.isFinite(number) ? value.toString() : "null");
    } else if (value instanceof Number number) {
      out.append(finiteText(number));
    } else if (value instanceof Map<?, ?> map) {
      out.append('{');
      boolean first = true;
      for (Map.Entry<?, ?> entry : map.entrySet()) {
        if (!first) {
          out.append(',');
        }
        first = false;
        quote(out, String.valueOf(entry.getKey()), maxChars);
        out.append(':');
        append(out, entry.getValue(), depth + 1, maxChars);
        check(out, maxChars);
      }
      out.append('}');
    } else if (value instanceof Iterable<?> items) {
      out.append('[');
      boolean first = true;
      for (Object item : items) {
        if (!first) {
          out.append(',');
        }
        first = false;
        append(out, item, depth + 1, maxChars);
        check(out, maxChars);
      }
      out.append(']');
    } else if (value.getClass().isArray()) {
      out.append('[');
      int length = Array.getLength(value);
      for (int i = 0; i < length; i++) {
        if (i > 0) {
          out.append(',');
        }
        append(out, Array.get(value, i), depth + 1, maxChars);
        check(out, maxChars);
      }
      out.append(']');
    } else {
      throw new IllegalArgumentException("unsupported type " + value.getClass().getName());
    }
    check(out, maxChars);
  }

  private static String finiteText(Number number) {
    // BigInteger, Long, AtomicInteger 등은 toString이 JSON 숫자입니다. 그 밖의 Number는 double로 바꿉니다.
    String text = number.toString();
    if (text.matches("-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?")) {
      return text;
    }
    double value = number.doubleValue();
    return Double.isFinite(value) ? Double.toString(value) : "null";
  }

  private static void check(StringBuilder out, int maxChars) {
    if (out.length() > maxChars) {
      throw new IllegalArgumentException("longer than " + maxChars + " characters as JSON");
    }
  }

  private static void quote(StringBuilder out, String text, int maxChars) {
    // 아주 긴 글을 다 옮긴 뒤에 재지 않도록 먼저 봅니다.
    if (text.length() > maxChars) {
      throw new IllegalArgumentException("longer than " + maxChars + " characters as JSON");
    }
    out.append('"');
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      switch (c) {
        case '"' -> out.append("\\\"");
        case '\\' -> out.append("\\\\");
        case '\n' -> out.append("\\n");
        case '\r' -> out.append("\\r");
        case '\t' -> out.append("\\t");
        default -> {
          // 제어 문자와 짝이 없는 대리 문자는 이스케이프합니다. 짝이 없으면 UTF-8로 보낼 수 없습니다.
          boolean lone =
              (Character.isHighSurrogate(c)
                      && (i + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(i + 1))))
                  || (Character.isLowSurrogate(c)
                      && (i == 0 || !Character.isHighSurrogate(text.charAt(i - 1))));
          if (c < 0x20 || lone) {
            out.append(String.format("\\u%04x", (int) c));
          } else {
            out.append(c);
          }
        }
      }
    }
    out.append('"');
  }

  /** Map(키 순서 유지), List, String, Long, Double, Boolean, null 가운데 하나로 읽습니다. */
  static Object parse(String text) {
    Parser parser = new Parser(text);
    Object value = parser.value(0);
    parser.skipSpace();
    if (parser.position != text.length()) {
      throw new IllegalArgumentException("unexpected text after JSON");
    }
    return value;
  }

  private static final class Parser {
    private final String text;
    private int position;

    Parser(String text) {
      this.text = text;
    }

    void skipSpace() {
      while (position < text.length() && " \t\r\n".indexOf(text.charAt(position)) >= 0) {
        position++;
      }
    }

    private char peek() {
      skipSpace();
      if (position >= text.length()) {
        throw new IllegalArgumentException("unexpected end of JSON");
      }
      return text.charAt(position);
    }

    private void expect(char expected) {
      if (peek() != expected) {
        throw new IllegalArgumentException("expected " + expected + " at " + position);
      }
      position++;
    }

    Object value(int depth) {
      if (depth > MAX_DEPTH) {
        throw new IllegalArgumentException("too deeply nested");
      }
      char c = peek();
      if (c == '{') {
        position++;
        Map<String, Object> map = new LinkedHashMap<>();
        if (peek() == '}') {
          position++;
          return map;
        }
        while (true) {
          if (peek() != '"') {
            throw new IllegalArgumentException("expected a key at " + position);
          }
          String key = string();
          expect(':');
          map.put(key, value(depth + 1));
          if (peek() == ',') {
            position++;
            continue;
          }
          expect('}');
          return map;
        }
      }
      if (c == '[') {
        position++;
        List<Object> list = new ArrayList<>();
        if (peek() == ']') {
          position++;
          return list;
        }
        while (true) {
          list.add(value(depth + 1));
          if (peek() == ',') {
            position++;
            continue;
          }
          expect(']');
          return list;
        }
      }
      if (c == '"') {
        return string();
      }
      if (text.startsWith("true", position)) {
        position += 4;
        return Boolean.TRUE;
      }
      if (text.startsWith("false", position)) {
        position += 5;
        return Boolean.FALSE;
      }
      if (text.startsWith("null", position)) {
        position += 4;
        return null;
      }
      return number();
    }

    private String string() {
      expect('"');
      StringBuilder out = new StringBuilder();
      while (position < text.length()) {
        char c = text.charAt(position++);
        if (c == '"') {
          return out.toString();
        }
        if (c < 0x20) {
          break;
        }
        if (c != '\\') {
          out.append(c);
          continue;
        }
        if (position >= text.length()) {
          break;
        }
        char escaped = text.charAt(position++);
        switch (escaped) {
          case '"', '\\', '/' -> out.append(escaped);
          case 'b' -> out.append('\b');
          case 'f' -> out.append('\f');
          case 'n' -> out.append('\n');
          case 'r' -> out.append('\r');
          case 't' -> out.append('\t');
          case 'u' -> {
            if (position + 4 > text.length()) {
              throw new IllegalArgumentException("bad escape");
            }
            out.append((char) Integer.parseInt(text.substring(position, position + 4), 16));
            position += 4;
          }
          default -> throw new IllegalArgumentException("bad escape");
        }
      }
      throw new IllegalArgumentException("unterminated string");
    }

    private Object number() {
      int start = position;
      while (position < text.length() && "+-0123456789.eE".indexOf(text.charAt(position)) >= 0) {
        position++;
      }
      String token = text.substring(start, position);
      if (!token.matches("-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?")) {
        throw new IllegalArgumentException("unexpected value at " + start);
      }
      if (token.indexOf('.') < 0 && token.indexOf('e') < 0 && token.indexOf('E') < 0) {
        try {
          return Long.parseLong(token);
        } catch (NumberFormatException tooLarge) {
          return Double.parseDouble(token);
        }
      }
      return Double.parseDouble(token);
    }
  }
}
